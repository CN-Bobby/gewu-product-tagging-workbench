"""Browser regression for the running local workbench. All paid and mutating APIs are intercepted."""
import argparse
import os
import sys
import tempfile
from contextlib import contextmanager, nullcontext
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

BASE = 'http://127.0.0.1:5174/'
PAGES = ['home', 'keyword', 'amazon-reviews-voc', 'amazon-voc', 'xunlongjue',
         'amazon-scraper', 'product-archive', 'projects', 'settings', 'tagging', 'usage']
SIZES = [(1366, 768), (1920, 1080), (660, 870)]
ACTIONS = ['核算调用量','开始扫描','预览输入','开始采集','上传并开始分析','开始采集评论','采集并分析评论']

def visit(page, path):
    page.goto(BASE+'#/'+path, wait_until='domcontentloaded')
    page.locator('.app-content').wait_for()
    page.wait_for_function("path=>location.hash==='#/'+path",arg=path)
    # Hash changes can reuse the previous document's network-idle event while a chunk is loading.
    root = {
        'home': '.tools-home', 'keyword': '.keyword-page', 'amazon-voc': '.arv-workbench',
        'amazon-reviews-voc': '.arv-workbench', 'amazon-reviews': '.arv-workbench',
        'amazon-scraper': '.amazon-scraper-page', 'xunlongjue': '.xj-page', 'projects': '.project-manager',
        'product-archive': '.pa-page', 'settings': '.global-settings-page', 'usage': '.usage-statistics',
        'tagging': '.sheet-panel, .app-content .empty',
    }[path.split('/')[0]]
    page.locator(root).first.wait_for()
    page.wait_for_load_state('networkidle')
    assert not page.locator('.module-failure').count(), path

def inspect_pages(page, output):
    failures = []
    for w,h in SIZES:
        page.set_viewport_size(dict(width=w,height=h))
        for name in PAGES:
            visit(page,name)
            if name=='amazon-scraper':
                expect(page.locator('.amazon-runtime')).not_to_contain_text('正在检查运行环境')
            # Resizing collapses the sidebar. Measure the destination layout, not an animation frame.
            page.evaluate("""async () => {
              await document.fonts.ready;
              await Promise.allSettled(document.getAnimations()
                .filter(a => a instanceof CSSTransition).map(a => a.finished));
            }""")
            layout = page.evaluate("""() => {
              const area=document.querySelector('.app-content');
              const buttons=[...area.querySelectorAll('button')].filter(b=>b.offsetWidth && b.offsetHeight)
                 .map(b=>[b.innerText,Math.round(b.getBoundingClientRect().bottom)]);
              const over=[document.documentElement,area,...area.querySelectorAll('main,section,nav,header,fieldset,.keyword-page,.arv-workbench')]
               .filter(e=>e.clientWidth>0&&e.scrollWidth>e.clientWidth+3).map(e=>[e.className,e.scrollWidth-e.clientWidth]);
              return {buttons,over}
            }""")
            if output: page.screenshot(path=output/f'{w}-{name}.png', animations='disabled')
            print(w,name,layout['over'],layout['buttons'][:11],flush=True)
            for label,y in layout['buttons']:
                if w>=1300 and label in ACTIONS and y>h: failures.append((w,name,label,y))
            if layout['over']: failures.append((w,name,layout['over']))
    visit(page,'keyword')
    if page.get_by_role('button',name='配置 SellerSprite').count():
        field=page.get_by_label('站点组 1 ASIN')
        field.fill('B000000002')
        page.get_by_role('button',name='配置 SellerSprite').click()
        expect(page.get_by_label('SellerSprite MCP 密钥')).to_be_visible()
        page.go_back()
        expect(field).to_have_value('B000000002')
    assert not failures, failures

def check_flows(page, output):
    """Exercise real components with isolated in-memory API fixtures, never a live job."""
    projects=[dict(id='a',name='测试项目 A'),dict(id='b',name='测试项目 B')]
    model=dict(default_model='test/text',default_credential_id='mock-credential',defaults=['test/text'],
               providers=[dict(name='test',model_refs=['test/text'],credentials=[dict(id='mock-credential',enabled=True,authorized=True)])],
               sorftime={'key_configured':True},brightdata={'key_configured':True})
    kw=dict(run_id='k1',workspace_id='a',display_name='测试关键词',status='done',artifacts=[dict(name='result.xlsx',bytes=4)])
    review=dict(id='r1',workspace_id='a',status='completed',site='US',items=[],asins=['B000000001'],
                voc_handoff={'run_id':'v1'},created_at=1731000000)
    voc=dict(id='v1',workspace_id='a',project_id='vp',status='completed',current_revision=1,artifacts=['html','excel','quality'],sources={})
    scan=dict(id='x1',run_id='x1',site='US',workspace_id='b',node_id='3760901',category='测试类目',status='PARTIAL_DONE',revision=1,
              metadata=dict(name='测试类目'),report_url='/api/xunlongjue/runs/x1/report')
    image_job=dict(id='i1',workspace_id='a',items=[],status='failed',revision=1,total=2,completed=0,retryable=2,can_download=True,created_at=1731000000)
    dataset=dict(id='sheet',workspace_id='a',name='回归商品表',headers=['ASIN','标题'],sheet='Sheet1')
    draft=dict(dataset=dataset,cursor=1,columns=[],jobs=[],versions=[],messages=[],questions=[],proposals=[],
               rows=[dict(id='row1',anchor='B000000001',raw={'标题':'测试水杯'},cells={},assets=[])])
    presets=[dict(id='preset-1',name='模拟策略',policy={})]
    writes=[]
    def fixture(route):
        req=route.request
        path=urlsplit(req.url).path.removeprefix('/api/')
        if req.method!='GET':
            body=req.post_data_json if 'application/json' in req.headers.get('content-type','') else {}
            writes.append((path,body))
            if path=='xunlongjue/presets/preset-1':
                assert req.method=='DELETE' and not req.post_data
                presets.clear()
                return route.fulfill(status=204)
            if path=='drafts/sheet/export':
                assert body=={'columns':[],'version':None}
                return route.fulfill(body=b'worksheet')
            if path=='amazon-scraper/jobs/i1/cancel':
                image_job.update(status='cancelled',revision=3,retryable=1)
                return route.fulfill(json=image_job)
            result={'keyword-research/plan':{'plan_hash':'h','budget':{'planned_total':2}},
                    'keyword-research/runs':kw,'xunlongjue/runs':scan,'amazon-reviews/jobs':review,
                    'amazon-voc/projects/vp/runs':voc,
                    'amazon-scraper/preview':dict(items=[{'asin':'B000000001'}],invalid=[],max_images_per_product=6),
                    'amazon-scraper/jobs':image_job}.get(path)
            if path=='amazon-scraper/jobs/i1/retry':
                image_job.update(status='running',revision=2,retryable=0)
                result=image_job
            return route.fulfill(status=200 if result else 409,json=result or {'detail':'unexpected mutation'})
        if '/artifacts/' in path or path.endswith('/download'):
            return route.fulfill(body=b'test',headers={'Content-Disposition':'attachment; filename="result.xlsx"'})
        if path.endswith('/events'): return route.fulfill(content_type='text/event-stream',body=': closed\n\n')
        data={'datasets':[dataset], 'drafts/sheet':draft, 'datasets/sheet/conversations':[], 'projects':projects,'settings/models':model,'home/summary':dict(recent_xunlongjue_runs=[scan]),
              'keyword-research/meta':dict(marketplaces=['US','DE'],node_top_n_options=[50,100],credential={'configured':True}),
              'keyword-research/runs':dict(runs=[kw]),'keyword-research/queue':dict(items=[]),
              'keyword-research/runs/k1':kw,'xunlongjue/settings':dict(key_configured=True),
              'xunlongjue/runs':[scan],'xunlongjue/runs/x1':scan,'xunlongjue/presets':presets,
              'amazon-scraper/runtime':dict(available=True),'amazon-scraper/jobs':[image_job],'amazon-scraper/jobs/i1':image_job,
              'amazon-reviews/jobs':[review],'amazon-reviews/settings':model,'amazon-reviews/jobs/r1':review,
              'amazon-voc/projects':[dict(id='vp',workspace_id='a',name='测试 VOC',marketplace='US',category='测试')],
              'amazon-voc/runs':[voc],'amazon-voc/settings':model,'amazon-voc/runs/v1':voc,
              'product-archive/archives/ar1':dict(id='ar1',category='测试档案',workspace_id='a',dataset={},metrics={}),
              'product-archive/archives/ar1/overview-drafts/latest-open':None}
        if path.endswith('/overview-sources'):return route.fulfill(status=503,json={'detail':'模拟资料不可用'})
        if path.startswith('projects/') and path.endswith('/library'):return route.fulfill(json={'artifacts':[]})
        if path in data:return route.fulfill(json=data[path])
        route.fallback()
    page.route(BASE+'api/**',fixture)
    def capture(name):
        if output: page.screenshot(path=output/f'fixture-{name}.png')
    def click(name):page.get_by_role('button',name=name,exact=True).click()
    def path(name):expect(page).to_have_url(BASE+'#/'+name)
    def project(value):
        page.get_by_label('当前项目',exact=True).select_option(value)
        expect(page.get_by_label('当前项目',exact=True)).to_have_value(value)
    visit(page,'keyword')
    field=page.get_by_label('站点组 1 ASIN')
    field.fill('B000000001')
    project('a')
    expect(field).to_have_value('B000000001')
    click('任务记录');path('keyword/queue')
    click('新建任务');path('keyword')
    page.reload()
    expect(field).to_have_value('B000000001')
    project('b');expect(field).to_have_value('')
    project('a');expect(field).to_have_value('B000000001')
    click('核算调用量');expect(page.get_by_text('确认并开始调研')).to_be_visible()
    assert not any(p.endswith('/runs') for p,_ in writes)
    click('确认并开始调研');path('keyword/run/k1')
    expect(page.get_by_role('button',name='下载',exact=True)).to_be_visible()
    more=page.locator('.keyword-task-row summary').first
    expect(more).to_be_visible()
    assert more.bounding_box()['height']<40, 'task actions should fit on one line'
    expect(page.locator('.keyword-process-pane')).not_to_contain_text('等待任务更新')
    capture('keyword')
    more.click()
    expect(page.get_by_role('button',name='重命名',exact=True)).to_be_visible()
    more.click()
    with page.expect_download() as download:click('下载')
    assert download.value.path().read_bytes()==b'test'
    plan_request,create_request=[b for path,b in writes if path.startswith('keyword-research/')]
    assert plan_request.get('workspace_id')==create_request.get('workspace_id')=='a', 'budget and creation must have the same workspace'
    for key in ['groups','options','model_ref','credential_id']:
        assert plan_request.get(key)==create_request.get(key),key
    assert create_request['plan_hash']=='h'
    print('OK keyword, project isolation, budget and download',flush=True)
    click('寻龙诀')
    node=page.get_by_role('textbox',name='类目 Node ID')
    node.fill('3760901');click('连接设置');path('settings/sorftime')
    expect(page.get_by_label('Sorftime API Key')).to_be_visible()
    page.go_back();expect(node).to_have_value('3760901')
    project('b');node.fill('3760901');page.get_by_role('textbox',name='类目名称').fill('测试类目')
    page.get_by_text('策略预设',exact=True).click()
    preset=page.get_by_label('具名策略预设')
    preset.select_option('preset-1')
    click('应用预设')
    click('删除预设')
    expect(preset).to_have_value('')
    assert not presets
    click('开始扫描');path('xunlongjue/run/x1')
    assert writes[-1][1]['workspace_id']=='b'
    expect(page.locator('.xj-run-detail')).to_contain_text('阶段完成')
    expect(page.get_by_text('下载报告',exact=True)).to_be_visible()
    expect(page.get_by_role('button',name='移入回收站',exact=True)).not_to_be_visible()
    capture('xunlongjue')
    page.get_by_text('管理扫描任务',exact=True).click()
    expect(page.get_by_role('button',name='移入回收站',exact=True)).to_be_visible()
    page.reload();expect(page.locator('.xj-run-detail')).to_be_visible()
    print('OK scan, settings, partial completion',flush=True)
    click('Amazon 评论 + VOC');project('a')
    path('amazon-reviews-voc')
    expect(page.locator('.arv-workbench textarea').first).to_be_visible()
    click('仅 VOC 分析');path('amazon-voc')
    expect(page.get_by_text('上传并开始分析')).to_be_visible()
    click('任务记录');path('amazon-voc/history')
    page.locator('.av-history button').first.click();path('amazon-voc/run/v1')
    expect(page.get_by_text('打开 HTML 报告')).to_be_visible()
    capture('voc')
    click('仅采集评论');path('amazon-reviews')
    page.locator('.arv-workbench textarea').first.fill('B000000001')
    page.get_by_text('采集来源与模型',exact=True).click()
    source=page.locator('.ar-source-select select')
    source.select_option('brightdata')
    before=len(writes)
    dialogs=[]
    def dismiss_cost(dialog):
        dialogs.append(dialog.message)
        dialog.dismiss()
    page.once('dialog',dismiss_cost)
    click('开始采集评论')
    assert len(writes)==before and 'Bright Data' in dialogs[0]
    source.select_option('auto')
    click('开始采集评论');path('amazon-reviews/run/r1')
    assert writes[-1][1]['workspace_id']=='a' and writes[-1][1]['mode']=='asins'
    page.reload();expect(page.get_by_text('查看关联 VOC')).to_be_visible()
    capture('reviews')
    click('查看关联 VOC');path('amazon-voc/run/v1')
    click('新建任务')
    page.locator('.av-setup select').first.select_option('vp')
    page.locator('.av-setup input[type=file]').set_input_files(dict(name='test.xlsx',mimeType='application/octet-stream',buffer=b'fixture'))
    page.reload()
    expect(page.get_by_text('浏览器无法恢复本地文件，请重新选择评论 Excel。')).to_be_visible()
    page.locator('.av-setup input[type=file]').set_input_files(dict(name='test.xlsx',mimeType='application/octet-stream',buffer=b'fixture'))
    click('上传并开始分析');path('amazon-voc/run/v1')
    print('OK reviews and VOC including history and upload',flush=True)
    click('Amazon 图片采集')
    page.locator('#amazon-input').fill('B000000001')
    click('预览输入');click('开始采集');path('amazon-scraper/run/i1')
    assert writes[-1][1]['workspace_id']=='a'
    capture('image-failed')
    with page.expect_download() as workbook:click('下载导入工作簿')
    assert workbook.value.path().read_bytes()==b'test'
    click('继续 / 重试');expect(page.locator('.amazon-current-job')).to_contain_text('采集中')
    click('取消')
    expect(page.locator('.amazon-jobs-card')).to_contain_text('任务已取消')
    click('任务记录');path('amazon-scraper/history')
    page.locator('.amazon-history-list button').first.click();path('amazon-scraper/run/i1')
    click('关键词调研');path('keyword/run/k1')
    click('总览');page.locator('.home-recent').first.click();path('xunlongjue/run/x1')
    expect(page.get_by_label('当前项目',exact=True)).to_have_value('b')
    print('OK image collection, retry, module return and home deep link',flush=True)
    visit(page,'amazon-voc/run/v1')
    expect(page.get_by_label('当前项目',exact=True)).to_have_value('a')
    expect(page.get_by_text('打开 HTML 报告')).to_be_visible()
    visit(page,'product-archive/ar1')
    expect(page.get_by_text('参考资料暂时无法加载',exact=False).first).to_be_visible()
    expect(page.locator('.pa-dossier')).to_contain_text('测试档案')
    visit(page,'projects/a/trash')
    expect(page.get_by_text('返回项目文件')).to_be_visible()
    visit(page,'projects/b')
    expect(page.get_by_text('返回项目文件')).to_have_count(0)
    print('OK archive partial outage and project trash',flush=True)
    visit(page,'tagging')
    expect(page.locator('.agent-panel')).to_be_visible()
    page.get_by_label('选择 B000000001',exact=True).check()
    expect(page.locator('.workflow-dispatch-bar')).to_contain_text('已勾选 1 行')
    click('标签对话')
    expect(page.locator('.compatibility-note')).to_be_visible()
    click('Agent 会话')
    capture('worksheet')
    click('导出')
    with page.expect_download() as sheet: click('导出当前草稿')
    assert sheet.value.path().read_bytes()==b'worksheet'
    assert not any('/chat' in path for path,_ in writes)
    print('OK tagging selection, conversation history and workbook export',flush=True)

@contextmanager
def offline_api(dist):
    """Serve the build and GET requests in-process, without touching the daily instance."""
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))
    if not (dist / 'index.html').is_file():
        raise FileNotFoundError(f'Build the frontend first: {dist}')
    temp_root = root / '.test-temp'
    temp_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=temp_root, ignore_cleanup_errors=True) as tmp:
        os.environ.update(TAG_STORAGE=tmp, GEWU_PROFILE='test', GEWU_TEST_EXTERNAL_EFFECTS='offline',
                          LOCALAPPDATA=tmp, APPDATA=tmp, TAG_PROVIDER_HOME=str(Path(tmp)/'providers'),
                          TAG_FRONTEND_DIST=str(dist))
        from fastapi.testclient import TestClient
        from backend.app import app
        with TestClient(app) as client:
            yield client


def handle_request(route, client):
    request = route.request
    if not request.url.startswith(BASE) or request.method not in ('GET', 'HEAD'):
        return route.abort()
    if client is None:
        return route.continue_()
    url = urlsplit(request.url)
    if url.path.endswith('/events'):
        return route.fulfill(content_type='text/event-stream', body=': closed\n\n')
    response = client.get(url.path + ('?' + url.query if url.query else ''))
    return route.fulfill(status=response.status_code, body=response.content,
                         content_type=response.headers.get('content-type', 'application/octet-stream'))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--screens',type=Path)
    parser.add_argument('--layout',action='store_true')
    parser.add_argument('--dist',type=Path,help='Test a built frontend offline, with a temporary database')
    args=parser.parse_args()
    if args.screens: args.screens.mkdir(parents=True,exist_ok=True)
    environment = offline_api(args.dist.resolve()) if args.dist else nullcontext()
    with environment as client, sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge', headless=True)
        page=browser.new_page(viewport={'width':1366,'height':768}, service_workers='block')
        page.set_default_timeout(6500)
        errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.route('**/*',lambda route:handle_request(route,client))
        if args.layout: inspect_pages(page,args.screens)
        else: check_flows(page,args.screens)
        assert not errors,errors
        browser.close()


if __name__=='__main__':
    main()
