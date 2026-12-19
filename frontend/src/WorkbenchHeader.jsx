import { WorkbenchNavigation } from './workbenchNavigation';
import { navigationPageLabel, PAGE } from './workbenchFlow';
import { RuntimeActions } from './RuntimeActions';
import React from 'react';
export function WorkbenchHeader({ buildInfo, navigate, page, switchModule, children }) {
  return (
    <header className="topbar">
      <div className="brand" role="button" onClick={() => navigate('home')}>
        <span className="brand-mark">格</span>
        <div>
          格物<span>商品工作台 · {buildInfo?.build_id || __APP_VERSION__}</span>
          {buildInfo && (buildInfo.build_mode === 'dev' || buildInfo.dirty) && (
            <span className="dev-badge">
              {buildInfo.build_mode === 'dev' ? '开发测试构建' : '开发版'}
              {buildInfo.dirty ? ' · 有未提交改动' : ''}
            </span>
          )}
        </div>
      </div>
      <WorkbenchNavigation page={page} routeKey={location.hash} navigate={switchModule} />
      <div className="topbar-context">
        {children}{' '}
        {(page === 'projects' || page === PAGE.USAGE) && (
          <span className="topbar-current-page" aria-current="page">
            {navigationPageLabel(page)}
          </span>
        )}
      </div>
      <RuntimeActions />{' '}
    </header>
  );
}
