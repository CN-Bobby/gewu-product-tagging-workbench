import React, { useRef, useState, useEffect } from 'react';
import { toggle, pretty } from './worksheetValues';
import { api } from '../api';
import { MessageSquare, Plus, Trash2, RotateCcw } from 'lucide-react';
import { AgentPanel } from '../agentPanel';
function QuestionCard({ question, onAnswer, answering, readOnly }) {
  const [selected, setSelected] = useState([]),
    [reply, setReply] = useState('');
  const pending = question.status === 'pending',
    answerable = pending && !readOnly;
  if (question.business)
    return (
      <section className={'question-card ' + question.status}>
        <h4>{question.prompt}</h4>
        {question.options.map((o) => (
          <label key={o.option_id}>
            <input
              type={question.multiple ? 'checkbox' : 'radio'}
              name={question.id}
              disabled={!answerable || answering}
              checked={selected.includes(o.option_id)}
              onChange={() =>
                setSelected((xs) => (question.multiple ? toggle(xs, o.option_id) : [o.option_id]))
              }
            />
            {o.label}
          </label>
        ))}
        {readOnly && pending ? (
          <p>历史问题只作查看；新的问题请在「Agent 会话」中回答。</p>
        ) : pending ? (
          <>
            <textarea
              aria-label="补充回答"
              placeholder="也可以直接输入自己的回答"
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              disabled={answering}
            />
            <button
              disabled={answering || (!selected.length && !reply.trim())}
              onClick={() => onAnswer(question, { option_ids: selected, text: reply })}
            >
              提交回答
            </button>
            <button disabled={answering} onClick={() => onAnswer(question, { skip: true })}>
              跳过问题并继续
            </button>
          </>
        ) : (
          <p>
            {question.status === 'skipped'
              ? '已跳过，未选择任何答案'
              : question.status === 'answered'
                ? '你的回答：' + question.selected_label
                : '问题已结束，可继续对话'}
          </p>
        )}
      </section>
    );
  return (
    <section className={'question-card ' + question.status}>
      <div className="question-kicker">{question.header || '需要你选择'}</div>
      <h4>{question.prompt}</h4>
      <div className="question-options">
        {question.options.map((option) => (
          <button
            key={option.option_id}
            disabled={!answerable || answering}
            className={question.selected_option_id === option.option_id ? 'selected' : ''}
            onClick={() => answerable && onAnswer(question, option)}
          >
            <b>{option.label}</b>
            {option.description && <span>{option.description}</span>}
          </button>
        ))}
      </div>
      {readOnly && pending && <p>历史问题只作查看；新的问题请在「Agent 会话」中回答。</p>}
      {question.status === 'answered' && <p>你的选择：{question.selected_label}</p>}
      {question.status === 'cancelled' && <p>本次问题已停止，未执行任何任务。</p>}
      {question.status === 'interrupted' && <p>问题交互已中断，请重新发送最后一条消息。</p>}
    </section>
  );
}
function ChatMessage({ message, legacy, questions, onAnswer, answering, onBind, readOnly }) {
  const presentation = message.presentation || {},
    assistant = message.role === 'assistant';
  const waiting = questions.some((q) => q.status === 'pending');
  const discussion = presentation.discussion || (message.status === 'running' ? '' : message.text);
  const technical = [...(presentation.technical_notes || [])];
  const hasTechnical = !!(
    technical.length ||
    Object.keys(message.technical || {}).length ||
    (presentation.activity || []).length
  );
  const progress = presentation.progress || {};
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (message.status !== 'running') return undefined;
    const timer = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(timer);
  }, [message.status]);
  const ago = (value) => {
    if (!value) return null;
    const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
    return seconds < 90 ? seconds + ' 秒' : Math.round(seconds / 60) + ' 分钟';
  };
  const stalled =
    message.status === 'running' &&
    progress.last_activity &&
    Date.now() - new Date(progress.last_activity).getTime() > 420000;
  const progressLine =
    message.status === 'running' && progress.tool_calls != null ? (
      <p className="message-status">
        已运行 {ago(progress.started_at) || '—'} · 最近活动 {ago(progress.last_activity) || '刚刚'}前 · 工具{' '}
        {progress.tool_calls} 次（失败 {progress.failed_calls || 0}）
        {progress.current_tool ? ' · 当前：' + progress.current_tool : ''}
        {stalled ? ' · 仍在工作，可能较慢' : ''}
      </p>
    ) : null;
  const label = waiting
    ? '等待选择'
    : message.status === 'running'
      ? '正在回复'
      : message.status === 'failed'
        ? '需要处理'
        : message.status === 'interrupted'
          ? '已停止'
          : '';
  if (legacy)
    return (
      <div className={'message ' + message.role}>
        <div className="message-name">
          {message.role === 'user' ? '你' : 'Reasonix'}
          <span>{label}</span>
        </div>
        <div className="message-text">
          <details>
            <summary>改造前的对话记录（展开查看）</summary>
            {message.text}
          </details>
        </div>
      </div>
    );
  const attachments = (message.events || [])
    .filter((x) => x.type === 'attachments')
    .flatMap((x) => x.attachments || []);
  if (!assistant)
    return (
      <div className="message user">
        <div className="message-name">
          你<span>{label}</span>
        </div>
        {attachments.length > 0 && (
          <div className="message-images">
            {attachments.map((a) => (
              <figure key={a.id}>
                <img
                  alt={'图' + a.number}
                  src={`/api/datasets/${message.dataset_id}/conversations/${message.conversation_id}/attachments/${a.id}?thumbnail=true`}
                />
                <figcaption>
                  图{a.number}
                  <button onClick={() => onBind(a)}>绑定商品</button>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        <div className="message-text">{message.text}</div>
      </div>
    );
  return (
    <div className="message assistant">
      <div className="message-name">
        Reasonix<span>{label}</span>
      </div>
      <div className="message-business">
        {presentation.heading && <div className="message-heading">{presentation.heading}</div>}
        {presentation.summary && message.error_code && (
          <p className="message-error">{presentation.summary}</p>
        )}
        {discussion ? (
          <div className="message-text">{discussion}</div>
        ) : message.status === 'running' && !waiting ? (
          <div className="message-status">正在理解当前工作表…</div>
        ) : null}
        {progressLine}
        {message.status === 'running' && (presentation.activity || []).length > 0 && (
          <div className="message-activity" data-tick={tick}>
            {(presentation.activity || []).map((item, index) => (
              <p key={index}>
                {item.title}
                {item.status ? ' · ' + item.status : ''}
              </p>
            ))}
          </div>
        )}
      </div>
      {questions.map((question) => (
        <QuestionCard
          key={question.id}
          question={question}
          answering={answering === question.id}
          onAnswer={onAnswer}
          readOnly={readOnly}
        />
      ))}
      {hasTechnical && (
        <details className="operation-log">
          <summary>{message.error_code ? '技术详情' : '操作记录'}</summary>
          {(presentation.activity || []).map((item, index) => (
            <p key={index}>
              {item.title}
              {item.status ? ' · ' + item.status : ''}
            </p>
          ))}
          {technical.map((item, index) => (
            <pre key={index}>{item}</pre>
          ))}
          {Object.keys(message.technical || {}).length > 0 && <pre>{pretty(message.technical)}</pre>}
        </details>
      )}
    </div>
  );
}
export function Conversation({
  initialThreads = [],
  setError,
  did,
  textModel,
  visionModel,
  textCredential,
  visionCredential,
  setTextModel,
  setVisionModel,
  setBound,
  modelSettings,
  data,
  setNotice,
  agentMode,
  currentProposal,
  setAgentMode,
  handle,
  proposalInbox,
  visualAllowed,
  modelOptions,
}) {
  const [conversations, setConversations] = useState(initialThreads);
  const first = initialThreads.find((thread) => !thread.deleted);
  const [currentConversation, setCurrentConversation] = useState(first?.id || '');
  const [text, setText] = useState(first?.draft || '');
  const [recycleConversation, setRecycleConversation] = useState('');
  const chatEnd = useRef();
  const activeMessages = (data?.messages || []).filter(
    (message) => message.conversation_id === currentConversation
  );
  const streaming = activeMessages.some((message) => message.status === 'running');
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [data?.messages, data?.questions]);
  useEffect(() => {
    if (!did || !currentConversation) return;
    let current = true;
    const timer = setTimeout(() => {
      api(`/api/datasets/${did}/conversations/${currentConversation}`, {
        draft: text,
        model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || null,
        vision_credential_id: visionCredential || null,
      })
        .then(
          (updated) => current && setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)))
        )
        .catch((e) => current && setError(e.message));
    }, 500);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [did, currentConversation, text, textModel, visionModel, textCredential, visionCredential]);
  const saveConversationDraft = async (value = text, id = currentConversation) => {
    if (id)
      await api(`/api/datasets/${did}/conversations/${id}`, {
        draft: value,
        model: textModel,
        vision_model: visionModel,
        text_credential_id: textCredential || null,
        vision_credential_id: visionCredential || null,
      });
  };
  const switchConversation = async (id) => {
    await saveConversationDraft();
    const target = conversations.find((x) => x.id === id);
    setCurrentConversation(id);
    setText(target?.draft || '');
    if (target?.model) setTextModel(target.model);
    if (target?.vision_model) setVisionModel(target.vision_model);
    setBound('');
  };
  const createConversation = async () => {
    await saveConversationDraft();
    const item = await api(`/api/datasets/${did}/conversations`, { name: '新对话' });
    setConversations((xs) => [...xs, item]);
    setCurrentConversation(item.id);
    setText('');
    setBound('');
    const defaults = modelSettings?.defaults || [];
    if (defaults[0]) setTextModel(defaults[0]);
    if (defaults[1]) setVisionModel(defaults[1]);
  };
  const renameConversation = async () => {
    const item = conversations.find((x) => x.id === currentConversation),
      name = window.prompt('新的对话名称', item?.name || '');
    if (!name?.trim()) return;
    const updated = await api(`/api/datasets/${did}/conversations/${currentConversation}`, {
      name: name.trim(),
    });
    setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
  };
  const recycleCurrent = async () => {
    if (!currentConversation || !window.confirm('把此对话移入回收站？已确认的表格结果和任务不会删除。'))
      return;
    const updated = await api(`/api/datasets/${did}/conversations/${currentConversation}`, { deleted: true });
    const next = conversations.find((x) => !x.deleted && x.id !== currentConversation);
    setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
    setCurrentConversation(next?.id || '');
    setText(next?.draft || '');
  };
  const restoreConversation = async () => {
    if (!recycleConversation) return;
    const updated = await api(`/api/datasets/${did}/conversations/${recycleConversation}`, {
      deleted: false,
    });
    setConversations((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
    setRecycleConversation('');
    setCurrentConversation(updated.id);
    setText(updated.draft || '');
  };
  const destroyConversation = async () => {
    if (
      !recycleConversation ||
      !window.confirm('彻底删除这段聊天和原生会话文件？共享表格结果会保留，此操作不可恢复。')
    )
      return;
    await api(`/api/datasets/${did}/conversations/${recycleConversation}`, undefined, 'DELETE');
    setConversations((xs) => xs.filter((x) => x.id !== recycleConversation));
    setRecycleConversation('');
  };
  const bindAttachment = async (attachment) => {
    const value = window.prompt('输入商品标识（ASIN/SKU）或原始行号');
    if (!value) return;
    const row = data.rows.find((r) => r.anchor === value || String(r.row) === value.trim());
    if (!row) throw Error('未找到对应商品');
    await api(`/api/datasets/${did}/conversations/${currentConversation}/attachments/${attachment.id}/bind`, {
      product_id: row.id,
    });
    setNotice(`图${attachment.number}已绑定到 ${row.anchor}，批量使用补充图仍需在任务中确认。`);
  };

  return (
    <aside className="conversation">
      <div className="panel-heading">
        <MessageSquare size={18} />
        <strong>{agentMode ? 'Agent 会话' : '一起完善标签'}</strong>
        <button
          disabled={!!currentProposal}
          title={currentProposal ? '请先处理待确认提案' : agentMode ? '回到标签对话' : '打开 Agent 会话'}
          onClick={() => setAgentMode((v) => !v)}
        >
          {agentMode ? '标签对话' : 'Agent 会话'}
        </button>
        <button title="新建对话" onClick={() => handle(createConversation)}>
          <Plus size={15} />
        </button>
      </div>
      <div className="conversation-switcher">
        {conversations.some((x) => !x.deleted) ? (
          <select
            aria-label="切换对话"
            value={currentConversation}
            onChange={(e) => handle(() => switchConversation(e.target.value))}
          >
            {conversations
              .filter((x) => !x.deleted)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </select>
        ) : (
          <button className="primary" onClick={() => handle(createConversation)}>
            新建第一个对话
          </button>
        )}
        <button disabled={!currentConversation} onClick={() => handle(renameConversation)}>
          重命名
        </button>
        <button
          title="移入回收站"
          disabled={!currentConversation || streaming}
          onClick={() => handle(recycleCurrent)}
        >
          <Trash2 size={14} />
        </button>
      </div>
      {conversations.some((x) => x.deleted) && (
        <div className="conversation-recycle">
          <select
            aria-label="回收站"
            value={recycleConversation}
            onChange={(e) => setRecycleConversation(e.target.value)}
          >
            <option value="">回收站</option>
            {conversations
              .filter((x) => x.deleted)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </select>
          <button disabled={!recycleConversation} onClick={() => handle(restoreConversation)}>
            <RotateCcw size={13} />
            恢复
          </button>
          <button disabled={!recycleConversation} onClick={() => handle(destroyConversation)}>
            彻底删除
          </button>
        </div>
      )}
      {agentMode ? (
        <AgentPanel did={did} proposalInbox={proposalInbox} />
      ) : (
        <>
          <div className="chat-scroll">
            <div className="welcome">
              <small>从观察到一张好用的表</small>
              <h2>边聊，边整理。</h2>
              <p>讨论、打标、修正、聚合，可以随时穿插。所有结果都留在右侧草稿里。</p>
              {!visualAllowed && (
                <p className="capability-note">
                  当前部署关闭了自动视觉打标；可双击图片查看高清原图并人工核对。
                </p>
              )}
            </div>
            {activeMessages.map((m) => (
              <ChatMessage
                key={m.id}
                message={m}
                legacy={data.legacy_message_ids?.includes(m.id)}
                questions={(data.questions || []).filter((q) => q.message_id === m.id)}
                onBind={(a) => handle(() => bindAttachment(a))}
                readOnly
              />
            ))}
            <div ref={chatEnd} />
          </div>
          <div className="chat-models">
            <label>
              对话
              <select value={textModel} onChange={(e) => setTextModel(e.target.value)}>
                {modelOptions.map((x) => (
                  <option key={'t' + x.ref} value={x.ref}>
                    {x.ref}
                  </option>
                ))}
              </select>
            </label>
            <label>
              看图
              <select value={visionModel} onChange={(e) => setVisionModel(e.target.value)}>
                {modelOptions.map((x) => (
                  <option key={'v' + x.ref} value={x.ref}>
                    {x.ref}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="compatibility-note">
            <strong>旧版标签对话仅用于查看历史记录。</strong>
            <span>新的对话与打标请使用「Agent 会话」；这里不再发起新的旧版 Agent 回合。</span>
          </div>
        </>
      )}
    </aside>
  );
}
