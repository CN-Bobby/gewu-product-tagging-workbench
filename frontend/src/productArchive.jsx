import React from 'react';
import './productArchive.css';
import './productArchiveCompetition.css';
import './marketAnalysis.css';
import './productArchiveReading.css';
import { ReviewOriginalsPage, VocResultsPage } from './productArchiveLinkedPages';
import { useProductArchive } from './archive/useProductArchive';
import { ArchiveList } from './archive/ArchiveList';
import { ArchiveOverview } from './archive/ArchiveOverview';
import { SamplesPage } from './archive/ArchiveSamples.jsx';

export function ProductArchive(props) {
  const state = useProductArchive(props);
  const page = { ...props, ...state };
  if (props.view === 'list' || !props.view) return <ArchiveList {...page} />;
  if (props.view === 'reviews') return <ReviewOriginalsPage {...page} />;
  if (props.view === 'voc') return <VocResultsPage {...page} />;
  if (props.view === 'samples') return <SamplesPage {...page} />;
  if (!state.archive)
    return (
      <main className="pa-page">
        <p className="pa-muted">{state.error || '正在读取市场档案…'}</p>
      </main>
    );
  return <ArchiveOverview {...page} />;
}
