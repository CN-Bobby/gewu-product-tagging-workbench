import { archiveSources, matchesSource } from './archiveTestSource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const taggingPage = readFileSync(new URL('../src/tagging/ProjectDispatch.jsx', import.meta.url), 'utf8');
const shell = readFileSync(new URL('../src/WorkbenchApp.jsx', import.meta.url), 'utf8');
const archivePage = archiveSources().replace(/\s/g, '');
function matchSource(source, pattern) {
  assert.ok(matchesSource(source, pattern), `Missing source contract: ${pattern}`);
}
function notMatchSource(source, pattern) {
  assert.ok(!matchesSource(source, pattern), `Unexpected source contract: ${pattern}`);
}

const marketEditor = readFileSync(new URL('../src/MarketAnalysisEditor.jsx', import.meta.url), 'utf8');
const overviewHelpers = readFileSync(new URL('../src/productArchiveOverview.js', import.meta.url), 'utf8');
const projectPage = readFileSync(new URL('../src/projectManager.jsx', import.meta.url), 'utf8');
const projectTree = readFileSync(new URL('../src/projectSidebar.jsx', import.meta.url), 'utf8');
const projectPreview = readFileSync(new URL('../src/projectPreview.jsx', import.meta.url), 'utf8');
const projectFilesState = readFileSync(new URL('../src/projectFilesState.js', import.meta.url), 'utf8');

test('archive sample binding and replacement use the expected API contracts', async () => {
  const { bindArchiveDataset, replaceArchiveSample } = await import('../src/archive/sampleRequests.js');
  const calls = [];
  const request = async (...args) => {
    calls.push(args);
    return { id: 'archive' };
  };
  assert.deepEqual(await bindArchiveDataset(request, 'archive', 'new'), { id: 'archive' });
  const file = new Blob(['sample']);
  assert.deepEqual(await replaceArchiveSample(request, 'archive', file, 'project'), { id: 'archive' });
  assert.deepEqual(calls[0], ['/api/product-archive/archives/archive/dataset', { dataset_id: 'new' }]);
  assert.equal(calls[1][0], '/api/product-archive/archives/archive/import');
  assert.equal(calls[1][1].get('workspace_id'), 'project');
  assert.equal(await calls[1][1].get('file').text(), 'sample');
});

test('invalidated archive requests cannot update the current view', async () => {
  const { createRequestGate } = await import('../src/archive/archiveRequests.js');
  const gate = createRequestGate();
  const old = gate.issue();
  const current = gate.issue();
  assert.equal(old(), false);
  assert.equal(current(), true);
  gate.invalidate();
  assert.equal(current(), false);
});

test('tagging page owns guarded project dispatch from the existing selected rows', () => {
  matchSource(taggingPage, /workflow-dispatch-bar/);
  matchSource(taggingPage, /已勾选 \{selected\.length\} 行/);
  matchSource(taggingPage, /ensure-archive/);
  matchSource(taggingPage, /from-product-archive\/\$\{archive\.id\}\/runs/);
  matchSource(taggingPage, /from-product-archive\/\$\{archive\.id\}/);
  matchSource(taggingPage, /只推送商品详情链接中的子 ASIN/);
  matchSource(taggingPage, /any_exported/);
  matchSource(taggingPage, /最多选择 100 行/);
  matchSource(taggingPage, /mapping_confirmed/);
});

test('sample page is read-only and directs unconfirmed workflow back to tagging', () => {
  notMatchSource(archivePage, /推送关键词调研/);
  notMatchSource(archivePage, /启动 Amazon 评论采集/);
  matchSource(archivePage, /只读预览/);
  matchSource(archivePage, /返回商品打标/);
});

test('project library uses the artifact API, folder routes, search, time sorting and downloads', () => {
  matchSource(projectPage, /\/api\/projects\/\$\{workspaceId\}\/library/);
  matchSource(projectPage, /filterProjectArtifacts/);
  matchSource(projectPage, /artifactDownloadUrl\(workspaceId, item\)/);
  matchSource(projectFilesState, /artifacts\/\$\{encodeURIComponent\(item\.id\)\}\/download/);
  matchSource(projectPage, /item\.downloadable/);
  matchSource(projectPage, /pm-sort/);
  matchSource(projectPage, /projects\/\$\{workspaceId\}\/folders/);
  notMatchSource(projectPage, /project\.root/);
});

test('global project tree is present on application pages and previews use workbook and sandboxed HTML contracts', () => {
  matchSource(shell, /<ProjectSidebar/);
  matchSource(projectTree, /\/api\/projects\/\$\{encodeURIComponent\(project\.id\)\}\/library/);
  matchSource(projectFilesState, /data_x/);
  matchSource(projectPreview, /\/workbook\?/);
  matchSource(projectPreview, /limit: '50'/);
  matchSource(projectPreview, /sandbox=""/);
  matchSource(projectPreview, /\/html/);
});

test('Product Archive confirms a mapping with the backend PUT contract', () => {
  matchSource(archivePage, /\/api\/product-archive\/archives\/\$\{archiveId\}\/mapping`,\{mapping\},'PUT'\)/);
});

test('Product Archive keeps chart, image preview and slicer without the full project file list', () => {
  matchSource(archivePage, /role="dialog" aria-modal="true"/);
  matchSource(archivePage, /价格 &amp; 销量 \/ 链接数/);
  matchSource(archivePage, /档案指标已按 Data X 标签重新计算/);
  matchSource(archivePage, /本次使用资料/);
  notMatchSource(archivePage, /历史文件，仅登记/);
});

test('overview suggestions use the four linked business outputs and poll their result', () => {
  matchSource(archivePage, /\/overview-drafts/);
  matchSource(archivePage, /overview-sources/);
  matchSource(archivePage, /本次分析的业务产物/);
  matchSource(archivePage, /selected_source_ids:selectedOverviewSources/);
  matchSource(archivePage, /档案关联打标表（含图片）/);
  matchSource(archivePage, /关键词任务产出表格/);
  matchSource(archivePage, /评论任务产出表格/);
  matchSource(archivePage, /VOC HTML 报告/);
  matchSource(archivePage, /public_research:true/);
  notMatchSource(archivePage, /请先选择至少一份当前档案关联的业务产物/);
  notMatchSource(archivePage, /pa-source-url-input|parseSourceUrls|source_urls:/);
  matchSource(archivePage, /分析阶段/);
  matchSource(archivePage, /setTimeout/);
  matchSource(archivePage, /public_research_diagnostics\?\.message/);
  matchSource(archivePage, /public_research_status==='partial'/);
  matchSource(archivePage, /input_routing\.text_chars/);
});

test('switching archive routes remounts the page to isolate draft state', () => {
  matchSource(shell, /<ProductArchive key=\{route\.archiveId\|\|'archive-list'\}/);
});

test('overview uses one whole-analysis decision and persists editable dynamic modules', () => {
  matchSource(archivePage, /保留整份分析/);
  matchSource(archivePage, /忽略整份分析/);
  notMatchSource(archivePage, /采纳建议|忽略建议/);
  matchSource(archivePage, /analysisSuggestions/);
  matchSource(archivePage, /overview_modules:editableModules/);
  matchSource(archivePage, /market_analysis:market/);
  matchSource(archivePage, /draftMarketAnalysis/);
  matchSource(marketEditor, /添加形态/);
  matchSource(marketEditor, /添加情境/);
  matchSource(marketEditor, /添加待验证/);
  matchSource(marketEditor, /product_form_ids/);
  matchSource(marketEditor, /context_ids/);
  matchSource(marketEditor, /删除商品形态/);
  matchSource(marketEditor, /删除需求情境/);
  matchSource(marketEditor, /按原有信息保留/);
  matchSource(archivePage, /accepted_suggestion_ids/);
  matchSource(archivePage, /ignored_suggestion_ids/);
  matchSource(archivePage, /expected_updated_at/);
  matchSource(archivePage, /冲突/);
});

test('v2 overall review records ignore without patching saved archive content', () => {
  matchSource(archivePage, /overview-drafts\/\$\{overviewRunId\}\/review/);
  matchSource(archivePage, /\{decision,expected_updated_at:archive\?\.updated_at/);
  matchSource(archivePage, /decision==='accepted'\?\{market_analysis:draftMarketAnalysis\}:\{\}/);
  matchSource(archivePage, /const saved=response\.archive\|\|\(?await api/);
  matchSource(
    readFileSync(new URL('../src/productArchive.css', import.meta.url), 'utf8'),
    /details\.ma-old-draft-disclosure:not\(\[open\]\)>.overview-suggestion-preview\{display:none/
  );
  matchSource(archivePage, /setOverviewRun\(null\);setOverviewRunId\(''\);sessionStorage\.removeItem/);
});

test('archive list render tolerates the archive being unset before route data loads', () => {
  notMatchSource(archivePage, /overviewRun\?\.suggestions\?\?archive\.overview_suggestions/);
  matchSource(archivePage, /overviewRun\?\.suggestions\?\?archive\?\.overview_suggestions/);
});

test('overview keywords are read only from archived keyword workflow results', () => {
  matchSource(overviewHelpers, /createDefaultOverviewModules/);
  matchSource(overviewHelpers, /title: '业务关键词', read_only: true/);
  matchSource(overviewHelpers, /read_only/);
});

test('analysis evidence metadata and product narrative have distinct presentation', () => {
  matchSource(marketEditor, /证据来源/);
  matchSource(marketEditor, /商品完整描述/);
  matchSource(marketEditor, /商品形态：旧档案未记录/);
  matchSource(marketEditor, /segment_id/);
  matchSource(marketEditor, /sourceManifest = \[\]/);
  matchSource(marketEditor, /sourceManifest=\{sourceManifest\}/);
  notMatchSource(marketEditor, /\['classification', 'limits'\]\.map/);
  matchSource(marketEditor, /readOnly \? \(\s*<ContextReadingSummary context=\{context\}/);
  matchSource(marketEditor, /collections\.demand_contexts\.fields\.map/);
  matchSource(marketEditor, /function Basis\(/);
  matchSource(marketEditor, /<Basis readOnly=\{readOnly\} value=\{item\.basis\}/);
  matchSource(marketEditor, /<Basis readOnly=\{readOnly\} value=\{form\.basis\}/);
  matchSource(marketEditor, /readOnly \? \(\s*<AssociationSummary\s*title="关联商品形态"/);
  matchSource(marketEditor, /emptyLabel="未归类"/);
  matchSource(marketEditor, /readOnly \? \(\s*<AssociationSummary\s*title="关联商品形态与情境"/);
  matchSource(marketEditor, /emptyLabel="未关联形态或情境"/);
  matchSource(marketEditor, /<fieldset className="ma-associations">\s*<legend>关联商品形态/);
  matchSource(
    marketEditor,
    /!readOnly && \(\s*<button type="button" onClick=\{\(\) => onChange\(removeMarketItem\(analysis, 'cross_cutting'/
  );
  matchSource(archivePage, /查看分析覆盖与过滤说明/);
  matchSource(archivePage, /applyGeneratedAnalysis/);
});

test('legacy editor restores custom module and item add/remove actions with read-only protection', () => {
  matchSource(marketEditor, /新增自定义模块/);
  matchSource(marketEditor, /createOverviewModule\(title\)/);
  matchSource(marketEditor, /addOverviewItem\(items, module\.id\)/);
  matchSource(marketEditor, /removeOverviewItem\(items, module\.id, item\.id\)/);
  matchSource(marketEditor, /removeOverviewModule\(items, module\.id\)/);
  matchSource(marketEditor, /!module\.read_only && !module\.field_key/);
  matchSource(marketEditor, /window\.confirm\(`删除自定义模块/);
  matchSource(marketEditor, /window\.confirm\('删除这条历史内容？'/);
  matchSource(marketEditor, /!editing \|\| module\.read_only/);
});

test('saved analysis reloads its source manifest and conflict handling covers backend HTTP 400 copy', () => {
  matchSource(archivePage, /archive\.market_analysis_run_id/);
  matchSource(archivePage, /savedAnalysisRun/);
  matchSource(archivePage, /<AnalysisSourceSummary manifest=\{savedAnalysisRun\.source_manifest\}/);
  notMatchSource(archivePage, /<ProjectFiles/);
  notMatchSource(archivePage, /\/api\/projects\/\$\{workspaceId\}\/files/);
  matchSource(archivePage, /已被其他操作更新/);
});

test('successful whole-analysis decision retires the draft while later manual save remains available', () => {
  matchSource(archivePage, /setOverviewRun\(null\);setOverviewRunId\(''\);sessionStorage\.removeItem/);
  matchSource(archivePage, /setOverviewModules\(createDefaultOverviewModules\(value\)\)/);
  matchSource(archivePage, /const saveOverview=/);
});

test('overview generation defaults to archive category and no longer asks for a research month', () => {
  matchSource(archivePage, /categoryContext\|\|archive\?\.category/);
  matchSource(archivePage, /pa-research-setup/);
  matchSource(archivePage, /开始调研/);
  matchSource(archivePage, /pa-research-date-coverage/);
  notMatchSource(archivePage, /data_month_context/);
  notMatchSource(archivePage, /monthContext/);
  notMatchSource(archivePage, /source_filename\.split/);
});

test('failed overview drafts expose the failed phase, actual usage and offline recovery affordance', () => {
  matchSource(archivePage, /overviewRun\?\.status==='failed'/);
  matchSource(archivePage, /失败阶段：\{overviewPhaseLabel\(overviewRun\.phase\)\}/);
  matchSource(archivePage, /overviewRun\.recovery\?\.available/);
  matchSource(archivePage, /离线恢复分析结果/);
  matchSource(archivePage, /\/overview-drafts\/\$\{overviewRunId\}\/recover/);
  matchSource(archivePage, /\{\},'POST'/);
  notMatchSource(archivePage, /overviewRun\.raw_output|overviewRun\.raw_result/);
  matchSource(archivePage, /usage\?\.cost_status==='measured'/);
  matchSource(archivePage, /usage\?\.input_tokens/);
  matchSource(archivePage, /usage\?\.output_tokens/);
});

test('direct archive visit loads the latest open analysis without requiring old session storage', () => {
  matchSource(archivePage, /overview-drafts\/latest-open/);
  matchSource(archivePage, /if\(latest\?\.id\)\{setOverviewRunId\(latest\.id\)/);
});

test('overview recovery diagnostics explain missing fields and quality warnings without blocking whole-analysis review', () => {
  matchSource(archivePage, /diagnostics\.missing_fields/);
  matchSource(archivePage, /diagnostics\.module_gaps/);
  matchSource(archivePage, /diagnostics\?\.quality_warnings/);
  matchSource(archivePage, /recovery\?\.reason/);
  matchSource(archivePage, /超过 5 个细分/);
  matchSource(archivePage, /保留整份分析/);
  matchSource(archivePage, /忽略整份分析/);
});
