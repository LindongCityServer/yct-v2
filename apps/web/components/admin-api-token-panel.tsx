'use client';

import type {
  AdminApiTokenCreateResponse,
  AdminApiTokenListItem,
  AdminApiTokenListResponse,
  AdminApiTokenStatus,
  YctAdminMembership,
  YctUserLink,
} from '@yct/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { appPath } from '../lib/app-paths';
import { requestConfirmation } from '../lib/client-dialog-events';
import { publishToastRequested } from '../lib/client-toast-events';
import { AdminRefreshButton } from './admin-refresh-button';
import { Button } from './ui/button';
import { StatusText } from './ui/status';
import { Chip } from './ui/chip';

interface MembershipDirectory {
  memberships: YctAdminMembership[];
  users: YctUserLink[];
  message?: string;
}

interface CreatedToken {
  name: string;
  token: string;
  ownerUsername: string;
}

const expiryOptions = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天' },
  { value: '365', label: '365 天' },
  { value: '0', label: '永不过期' },
] as const;

export function AdminApiTokenPanel() {
  const [data, setData] = useState<AdminApiTokenListResponse | null>(null);
  const [directory, setDirectory] = useState<MembershipDirectory | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('30');
  const [ownerId, setOwnerId] = useState('self');
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [status, setStatus] = useState('正在读取接口 Token');
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  const [revokingIds, setRevokingIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    setStatus('正在读取接口 Token');
    try {
      const response = await fetch(appPath(`/api/admin/api-tokens${showAll ? '?scope=all' : ''}`), {
        cache: 'no-store',
      });
      const payload = (await response.json()) as AdminApiTokenListResponse & { message?: string };
      if (!response.ok) {
        setData(null);
        setStatus(payload.message ?? '接口 Token 暂不可用');
        return;
      }
      setData(payload);
      setStatus(
        payload.scope === 'all'
          ? `共 ${payload.items.length} 个 Token（全部管理员）`
          : `共 ${payload.items.length} 个 Token`,
      );
    } catch {
      setStatus('接口 Token 暂不可用');
    }
  }, [showAll]);

  useEffect(() => {
    void load();
  }, [load]);

  const canManageOthers = data?.canManageOthers === true;

  useEffect(() => {
    if (!canManageOthers) {
      return;
    }
    let cancelled = false;
    void fetch(appPath('/api/admin/memberships'), { cache: 'no-store' })
      .then(async (response) => {
        const payload = (await response.json()) as MembershipDirectory;
        if (!cancelled && response.ok) {
          setDirectory(payload);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canManageOthers]);

  const ownerOptions = useMemo(() => {
    if (!directory) {
      return [];
    }
    const usersById = new Map(directory.users.map((user) => [user.ldpassUserId, user]));
    return directory.memberships
      .filter((membership) => membership.status === 'active')
      .map((membership) => ({
        id: membership.ldpassUserId,
        label: `${usersById.get(membership.ldpassUserId)?.usernameSnapshot ?? membership.ldpassUserId} · ${
          membership.role === 'super_admin' ? '超级管理员' : '管理员'
        }`,
      }))
      .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
  }, [directory]);

  const create = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(appPath('/api/admin/api-tokens'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          expiresInDays: Number(expiresInDays),
          ...(ownerId !== 'self' ? { ownerLdpassUserId: ownerId } : {}),
        }),
      });
      const payload = (await response.json()) as AdminApiTokenCreateResponse & { message?: string };
      if (!response.ok || !payload.item || !payload.token) {
        publishToastRequested({ message: payload.message ?? 'Token 生成失败', tone: 'error' });
        return;
      }
      setCreated({
        name: payload.item.name,
        token: payload.token,
        ownerUsername: payload.item.ownerUsername,
      });
      setName('');
      setOwnerId('self');
      publishToastRequested({ message: 'Token 已生成，请立即复制保存。', tone: 'success' });
      await load();
    } catch {
      publishToastRequested({ message: 'Token 生成失败', tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (item: AdminApiTokenListItem) => {
    const confirmed = await requestConfirmation(
      `撤销 Token「${item.name}」？使用该 Token 的脚本会立即失效。`,
    );
    if (!confirmed) {
      return;
    }
    setRevokingIds((current) => [...current, item.id]);
    try {
      const response = await fetch(
        appPath(`/api/admin/api-tokens/${encodeURIComponent(item.id)}`),
        { method: 'DELETE' },
      );
      const payload = (await response.json()) as {
        item?: AdminApiTokenListItem;
        message?: string;
      };
      if (!response.ok) {
        publishToastRequested({ message: payload.message ?? 'Token 撤销失败', tone: 'error' });
        return;
      }
      publishToastRequested({ message: `已撤销：${item.name}`, tone: 'success' });
      await load();
    } catch {
      publishToastRequested({ message: 'Token 撤销失败', tone: 'error' });
    } finally {
      setRevokingIds((current) => current.filter((id) => id !== item.id));
    }
  };

  const copyCreatedToken = async () => {
    if (!created) {
      return;
    }
    setCopying(true);
    try {
      await navigator.clipboard.writeText(created.token);
      publishToastRequested({ message: 'Token 已复制到剪贴板。', tone: 'success' });
    } catch {
      publishToastRequested({
        message: '浏览器不允许自动复制，请手动选中 Token。',
        tone: 'warning',
      });
    } finally {
      setCopying(false);
    }
  };

  return (
    <section className="module-panel admin-api-token-panel" aria-labelledby="admin-api-token-title">
      <div className="section-heading">
        <div>
          <h1 id="admin-api-token-title">远程接口 Token</h1>
          <p className="muted">
            每个管理员只能查看和撤销自己的 Token；超级管理员可以查看、替其他管理员生成和撤销。 Token
            只在生成时显示一次，请立即保存。
          </p>
        </div>
        <div className="admin-content-actions">
          <span className="muted" role="status">
            {busy
              ? '正在生成 Token'
              : revokingIds.length
                ? `正在撤销 ${revokingIds.length} 个 Token`
                : status}
          </span>
          <AdminRefreshButton label="刷新 Token" onRefresh={load} resource="admin-api-tokens" />
        </div>
      </div>

      {created ? (
        <div className="admin-api-token-created" role="alert">
          <div className="admin-api-token-created-heading">
            <span className="material-symbols-outlined" aria-hidden="true">
              key
            </span>
            <div>
              <strong>{created.name}</strong>
              <p className="muted">
                所有者：{created.ownerUsername}。关闭本提示后将无法再次查看明文 Token。
              </p>
            </div>
          </div>
          <code className="admin-api-token-secret">{created.token}</code>
          <div className="admin-api-token-created-actions">
            <Button
              variant="primary"
              icon="content_copy"
              loading={copying}
              onClick={() => void copyCreatedToken()}
            >
              复制 Token
            </Button>
            <Button variant="secondary" onClick={() => setCreated(null)}>
              我已保存
            </Button>
          </div>
        </div>
      ) : null}

      <div className="admin-api-token-create">
        <label>
          <span>Token 名称</span>
          <input
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder="例如：批量翻译脚本"
            maxLength={80}
          />
        </label>
        <label>
          <span>有效期</span>
          <select
            value={expiresInDays}
            onChange={(event) => setExpiresInDays(event.currentTarget.value)}
          >
            {expiryOptions.map((option) => (
              <option value={option.value} key={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {canManageOthers && ownerOptions.length > 0 ? (
          <label>
            <span>创建给</span>
            <select value={ownerId} onChange={(event) => setOwnerId(event.currentTarget.value)}>
              <option value="self">我自己</option>
              {ownerOptions.map((option) => (
                <option value={option.id} key={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button
          type="button"
          variant="primary"
          icon="add"
          loading={busy}
          disabled={!name.trim()}
          onClick={() => void create()}
        >
          生成 Token
        </Button>
      </div>

      {canManageOthers ? (
        <div className="admin-api-token-scope">
          <Chip tone="primary" active={!showAll} icon="person" onClick={() => setShowAll(false)}>
            我的 Token
          </Chip>
          <Chip tone="primary" active={showAll} icon="groups" onClick={() => setShowAll(true)}>
            全部管理员
          </Chip>
        </div>
      ) : null}

      <div className="admin-api-token-list">
        {data?.items.length ? (
          data.items.map((item) => {
            const isRevoked = item.status === 'revoked';
            const isExpired = item.status === 'expired';
            return (
              <article
                className={`admin-api-token-row${isRevoked ? ' is-revoked' : ''}`}
                key={item.id}
              >
                <div className="admin-api-token-main">
                  <strong>{item.name}</strong>
                  <code>{item.tokenPrefix}</code>
                  <span className="muted">
                    {item.ownerUsername} ·{' '}
                    {item.ownerRole === 'super_admin' ? '超级管理员' : '管理员'}
                  </span>
                </div>
                <div className="admin-api-token-meta">
                  <span>创建：{formatDateTime(item.createdAt)}</span>
                  <span>
                    最后使用：{item.lastUsedAt ? formatDateTime(item.lastUsedAt) : '从未'}
                  </span>
                  <span>到期：{item.expiresAt ? formatDateTime(item.expiresAt) : '永不过期'}</span>
                </div>
                <span className={`admin-api-token-status is-${item.status}`}>
                  {formatTokenStatus(item.status)}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  icon="block"
                  loading={revokingIds.includes(item.id)}
                  disabled={isRevoked || isExpired}
                  onClick={() => void revoke(item)}
                >
                  撤销
                </Button>
              </article>
            );
          })
        ) : (
          <StatusText>
            当前还没有 Token。生成后请把明文 Token 保存到受控的脚本或密码管理器。
          </StatusText>
        )}
      </div>
    </section>
  );
}

function formatTokenStatus(status: AdminApiTokenStatus): string {
  return {
    active: '有效',
    expired: '已过期',
    revoked: '已撤销',
  }[status];
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
