'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { appPath } from '../lib/app-paths';
import { publishAdminDataChanged } from '../lib/client-admin-data-events';
import { requestConfirmation } from '../lib/client-dialog-events';
import { publishToastRequested } from '../lib/client-toast-events';
import { EditorDialogPortal } from './editor/editor-dialog-portal';
import { CheckboxRow } from './ui/checkbox-row';
import { Modal } from './ui/modal';
import { useListKeyboardNavigation } from './use-list-keyboard-navigation';

type Decision = 'approved' | 'rejected';
type ReviewRow = {
  id: string;
  label: string;
  pending: boolean;
  content: ReactNode;
  preview?: (trigger: HTMLButtonElement) => void;
};

const reviewSources = {
  operations: { path: '/api/admin/operations/assets', key: 'assetId', name: '内容素材' },
  materials: { path: '/api/admin/materials/drafts', key: 'draftId', name: '待审核物料' },
} as const;

/** 与 POI / 内容记录共用操作栏、行选择框和键盘巡检规则。只审核当前列表中的待审项。 */
export function AdminReviewList({
  resource,
  rows,
  empty,
  busy,
  setBusy,
  reload,
}: Readonly<{
  resource: keyof typeof reviewSources;
  rows: ReviewRow[];
  empty: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  reload: () => Promise<boolean>;
}>) {
  const source = reviewSources[resource];
  const listRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [rejectTargets, setRejectTargets] = useState<ReviewRow[]>([]);
  const [reason, setReason] = useState('');
  const [reviewing, setReviewing] = useState<{
    decision: Decision;
    rowId?: string;
    count: number;
  } | null>(null);
  const [failures, setFailures] = useState<string[]>([]);
  const pending = rows.filter((row) => row.pending);
  const selected = pending.filter((row) => selection.has(row.id));
  const allSelected = pending.length > 0 && selected.length === pending.length;
  const disabled = busy || !selected.length;

  useEffect(() => {
    // 刷新、筛选或收起列表后，隐藏的记录不参与操作，也不在重新出现时恢复勾选。
    if (selection.size !== selected.length) setSelection(new Set(selected.map((row) => row.id)));
  }, [selection.size, selected]);

  const review = async (targets: ReviewRow[], decision: Decision, batch: boolean) => {
    if (busy || inFlight.current || !targets.length) return;
    inFlight.current = true;
    const action = decision === 'approved' ? '通过' : '驳回';
    const errors: string[] = [];
    const succeeded = new Set<string>();
    const reviewReason =
      decision === 'rejected'
        ? batch
          ? reason.trim()
          : resource === 'operations'
            ? '后台退回'
            : undefined
        : undefined;
    setBusy(true);
    setFailures([]);
    setReviewing({ decision, rowId: batch ? undefined : targets[0].id, count: targets.length });
    try {
      // 两个批量接口均限制每次 100 条，按顺序分批，避免并发写入同一快照。
      for (let start = 0; start < targets.length; start += 100) {
        const chunk = targets.slice(start, start + 100);
        const endpoint = batch ? 'batch-review' : `${encodeURIComponent(chunk[0].id)}/review`;
        const response = await fetch(appPath(`${source.path}/${endpoint}`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            decision,
            reason: reviewReason,
            ...(batch ? { [`${source.key}s`]: chunk.map((row) => row.id) } : {}),
          }),
        });
        const data = await response.json().catch(() => null);
        if (!response.ok || !data || (batch && (data.ok !== true || !Array.isArray(data.failed)))) {
          errors.push(data?.message || `审核请求失败（HTTP ${response.status}），请核对后重试。`);
          break;
        }
        const failed = new Map<string, string>();
        if (batch) {
          for (const item of data.failed) failed.set(item[source.key], item.message || '审核失败');
          if (data.reviewedCount !== chunk.length - failed.size) {
            errors.push('审核结果不完整，请刷新后核对。');
            break;
          }
        }
        for (const row of chunk) {
          if (failed.has(row.id)) errors.push(`${row.label}：${failed.get(row.id)}`);
          else succeeded.add(row.id);
        }
      }
    } catch {
      errors.push('网络异常，部分审核结果未确认，请核对后重试。');
    } finally {
      if (succeeded.size) {
        setSelection((current) => new Set([...current].filter((id) => !succeeded.has(id))));
        publishAdminDataChanged({
          resource,
          reason: 'status_changed',
          occurredAt: new Date().toISOString(),
        });
      }
      const refreshed = await reload().catch(() => false);
      if (!refreshed) errors.push('列表刷新失败，请手动刷新后再操作。');
      const remaining = targets.length - succeeded.size;
      const summary = `已${action} ${succeeded.size} 条${remaining ? `，${remaining} 条失败或未确认` : ''}。`;
      publishToastRequested({
        message: summary + (errors[0] ?? ''),
        tone: !succeeded.size ? 'error' : errors.length ? 'warning' : 'success',
      });
      setReviewing(null);
      setFailures(errors);
      setRejectTargets([]);
      setReason('');
      setBusy(false);
      inFlight.current = false;
    }
  };

  const approveSelected = async () => {
    if (
      !disabled &&
      (await requestConfirmation(`确认批量通过所选的 ${selected.length} 条${source.name}吗？`))
    ) {
      await review(selected, 'approved', true);
    }
  };
  useListKeyboardNavigation({ containerRef: listRef, onBulkAction: () => void approveSelected() });

  return (
    <>
      <div className="admin-content-bulk-bar" role="group" aria-label={`${source.name}批量操作`}>
        <CheckboxRow
          className="admin-content-bulk-select"
          label={`选择当前列表 ${selected.length}/${pending.length}`}
          checked={allSelected}
          indeterminate={selected.length > 0 && !allSelected}
          disabled={busy || !pending.length}
          onChange={() => setSelection(new Set(allSelected ? [] : pending.map((row) => row.id)))}
        />
        <span className="muted" aria-live="polite">
          已选 {selected.length} 条，仅限待审核记录
        </span>
        <button
          type="button"
          disabled={disabled}
          aria-busy={(reviewing?.decision === 'approved' && !reviewing.rowId) || undefined}
          onClick={() => void approveSelected()}
        >
          批量通过
        </button>
        <button type="button" disabled={disabled} onClick={() => setRejectTargets(selected)}>
          批量驳回
        </button>
        <button type="button" disabled={disabled} onClick={() => setSelection(new Set())}>
          清空选择
        </button>
      </div>
      {reviewing ? (
        <div role="status" className="admin-review-feedback">
          正在{reviewing.decision === 'approved' ? '通过' : '驳回'} {reviewing.count} 条
          {source.name}…
        </div>
      ) : null}
      {failures.length ? (
        <div className="admin-review-feedback is-error">
          <ul>
            {failures.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div ref={listRef} className="admin-content-list" aria-label={`${source.name}记录`}>
        {rows.map((row) => {
          const checked = row.pending && selection.has(row.id);
          return (
            <article
              key={row.id}
              data-keyboard-list-item
              tabIndex={-1}
              className={`admin-content-item admin-content-record-item${checked ? ' is-deep-linked' : ''}`}
            >
              <label className="admin-content-select">
                <input
                  type="checkbox"
                  data-keyboard-select
                  aria-label={`选择${source.name} ${row.label}`}
                  disabled={busy || !row.pending}
                  checked={checked}
                  onChange={() =>
                    setSelection((current) => {
                      const next = new Set(current);
                      if (next.has(row.id)) next.delete(row.id);
                      else next.add(row.id);
                      return next;
                    })
                  }
                />
              </label>
              <div className="admin-review-content">{row.content}</div>
              <div className="admin-content-actions">
                {row.preview ? (
                  <button
                    type="button"
                    data-keyboard-open
                    onClick={(event) => row.preview?.(event.currentTarget)}
                  >
                    预览图片
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy || !row.pending}
                  aria-busy={
                    (reviewing?.rowId === row.id && reviewing.decision === 'approved') || undefined
                  }
                  onClick={() => void review([row], 'approved', false)}
                >
                  通过
                </button>
                <button
                  type="button"
                  disabled={busy || !row.pending}
                  aria-busy={
                    (reviewing?.rowId === row.id && reviewing.decision === 'rejected') || undefined
                  }
                  onClick={() => void review([row], 'rejected', false)}
                >
                  驳回
                </button>
              </div>
            </article>
          );
        })}
        {!rows.length ? <p className="muted">{empty}</p> : null}
      </div>
      {rejectTargets.length ? (
        <EditorDialogPortal>
          <Modal
            as="form"
            className="admin-poi-reject-dialog"
            labelledBy="admin-review-reject-title"
            onBackdropClick={() => {
              if (!busy) setRejectTargets([]);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (reason.trim()) void review(rejectTargets, 'rejected', true);
            }}
          >
            <div className="section-heading">
              <h2 id="admin-review-reject-title">批量驳回{source.name}</h2>
              <span className="muted">{rejectTargets.length} 条待审核记录</span>
            </div>
            <label>
              <span>统一驳回理由</span>
              <textarea
                autoFocus
                required
                maxLength={500}
                disabled={busy}
                value={reason}
                onChange={(event) => setReason(event.currentTarget.value)}
              />
            </label>
            <div className="admin-content-actions">
              <button type="button" disabled={busy} onClick={() => setRejectTargets([])}>
                取消
              </button>
              <button
                type="submit"
                disabled={busy || !reason.trim()}
                aria-busy={(reviewing?.decision === 'rejected' && !reviewing.rowId) || undefined}
              >
                确认批量驳回
              </button>
            </div>
          </Modal>
        </EditorDialogPortal>
      ) : null}
    </>
  );
}
