import {
  ASK_GROUP_LABEL,
  commandLabel,
  describePolicy,
  moduleLabel,
  resolveTarget,
} from './modules.mjs';

const USAGE = [
  '模块开关用法：',
  '/模块                    查看本群开关',
  '/模块 关 问一问          关闭问一问的全部可关范围（含现实查询）',
  '/模块 关 临东服          只关临东服的四个范围，现实查询和通用问答不动',
  '/模块 关 公交            只关「公交与线路」问答',
  '/模块 开 现实            单独开关「现实查询」',
  '/模块 开 天气            单独打开「天气」指令',
  '/模块 关 天气 铁路 视频解析  一次改多个，目标用空格分隔',
  '/模块 全关              关闭本群所有可调整的模块（常开项不受影响）',
  '/模块 全开              打开本群所有可调整的模块',
  '/模块 详情 实用工具      查看模块包含哪些指令',
  '/模块 恢复默认          清除本群自定义开关',
  '',
  '群主和群管理员可以调整；单个指令可以覆盖所属模块。',
  '认不出的目标会单独列出，不影响其它目标继续执行。',
].join('\n');

/** 批量组动作：/模块 全关、/模块 全部开启 等。 */
const BULK_TOGGLE_ACTIONS = new Map([
  ['全关', false],
  ['全部关', false],
  ['全部关闭', false],
  ['关闭全部', false],
  ['全开', true],
  ['全部开', true],
  ['全部开启', true],
  ['开启全部', true],
]);

/**
 * `/模块` 的命令实现。
 *
 * 这里只处理开关的读写和文案；权限来自事件里的 member_role，
 * 数据落在 GroupModuleStore，指令分发和问一问能力位由 bot.mjs 读取同一份策略。
 */
export function handleModuleCommand({ args = '', context, store, config, limiter } = {}) {
  const groupId = context?.kind === 'group' ? context.groupId : '';
  if (!groupId) {
    return {
      handled: true,
      reply: '功能开关按群保存，只能在群里 @我 设置；单聊沿用默认开关。',
    };
  }

  const rawArgs = String(args ?? '').trim();
  const bulkToggle = parseBulkToggle(rawArgs);
  const parts = rawArgs.split(/\s+/).filter(Boolean);
  const action = bulkToggle ? '' : (parts[0] ?? '');

  if (!action && !bulkToggle) {
    return { handled: true, reply: describePolicy(store.resolve(groupId)) };
  }

  const normalizedAction = normalizeAction(action);
  if (normalizedAction === 'help') {
    return { handled: true, reply: USAGE };
  }
  if (normalizedAction === 'reset') {
    if (!thisCanEdit()) {
      return { handled: true, reply: permissionDenied(context) };
    }
    const limited = takeLimit();
    if (limited) {
      return limited;
    }
    const result = store.resetGroup(groupId, actorOf(context));
    return {
      handled: true,
      reply: result.changed
        ? '已清除本群的自定义开关，恢复默认。发送「/模块」查看当前状态。'
        : '本群没有自定义开关，已经是默认状态。',
    };
  }

  if (bulkToggle) {
    return toggleTargets(['全部'], bulkToggle.enabled);
  }

  if (normalizedAction === 'toggle') {
    const enabled = normalizeToggle(parts.shift());
    const targetTexts = parts;
    if (targetTexts.length === 0) {
      return { handled: true, reply: '请告诉我要开或关哪个模块，例如「/模块 关 天气」。' };
    }
    return toggleTargets(targetTexts, enabled);
  }

  // 其他写法按“详情”处理：/模块 天气、/模块 详情 天气 都可以。
  const detailTarget = resolveTarget(
    normalizedAction === 'detail' ? parts.slice(1).join(' ') : parts.join(' '),
  );
  if (detailTarget) {
    return { handled: true, reply: describeTarget(detailTarget, store, groupId) };
  }

  return { handled: true, reply: USAGE };

  function toggleTargets(targetTexts, enabled) {
    const targets = [];
    const unknown = [];
    for (const text of targetTexts) {
      const target = resolveTarget(text);
      if (target) {
        targets.push(target);
      } else {
        unknown.push(text);
      }
    }
    if (targets.length === 0) {
      return { handled: true, reply: unknownReply(unknown) };
    }
    if (!thisCanEdit()) {
      return { handled: true, reply: permissionDenied(context) };
    }
    const limited = takeLimit();
    if (limited) {
      return limited;
    }
    if (targets.length === 1 && unknown.length === 0) {
      return {
        handled: true,
        reply: applyToggle({ target: targets[0], enabled, groupId, context, store }),
      };
    }
    return {
      handled: true,
      reply: applyMultiToggle({ targets, unknown, enabled, groupId, context, store }),
    };
  }

  function thisCanEdit() {
    return canEdit(context, config, store, groupId);
  }

  function takeLimit() {
    if (!limiter) {
      return null;
    }
    const userLimit = limiter.user.take(`module-user:${groupId}:${context.userId}`);
    if (!userLimit.allowed) {
      return {
        handled: true,
        reply: `调整得有点快，请 ${userLimit.retryAfterSec} 秒后再试。`,
      };
    }
    const groupLimit = limiter.group.take(`module-group:${groupId}`);
    if (!groupLimit.allowed) {
      return {
        handled: true,
        reply: `本群调整得有点频繁，请 ${groupLimit.retryAfterSec} 秒后再试。`,
      };
    }
    return null;
  }
}

function applyToggle({ target, enabled, groupId, context, store }) {
  const actor = actorOf(context);
  if (target.type === 'always') {
    return `「${commandLabel(target.commandId)}」是常开功能，不能关闭。`;
  }
  if (target.type === 'module') {
    const result = store.setModule(groupId, target.module.id, enabled, actor);
    const reply = describeChange(result, enabled, target.module.label);
    if (result.ok && result.changed && enabled) {
      return `${reply}${optInHint(target.module.id)}`;
    }
    return reply;
  }
  if (target.type === 'command') {
    const result = store.setCommand(groupId, target.commandId, enabled, actor);
    if (!result.ok) {
      return describeFailure(result);
    }
    if (!result.changed) {
      return `「${result.label}」本来就是${enabled ? '开' : '关'}的。`;
    }
    const moduleId = target.moduleId;
    const policy = store.resolve(groupId);
    const moduleOff = policy.modules[moduleId] === false;
    return [
      `已${enabled ? '打开' : '关闭'}本群的「${result.label}」。`,
      moduleOff
        ? `「${moduleLabel(moduleId)}」整体仍是关闭的，其他指令不会响应。`
        : `发送「/模块 ${enabled ? '关' : '开'} ${result.label}」可恢复。`,
    ].join('');
  }
  if (target.type === 'group') {
    return applyBulk({ target, enabled, groupId, actor, store });
  }
  return '没有识别出要修改的模块。发送「/模块」查看可调整的项。';
}

/**
 * 多目标批量开关：按用户输入的顺序逐项执行，
 * 已变更、本来就是、锁定、常开和认不出的目标分开说明，单个失败不影响其它项。
 */
function applyMultiToggle({ targets, unknown, enabled, groupId, context, store }) {
  const actor = actorOf(context);
  const changed = [];
  const unchanged = [];
  const locked = [];
  const always = [];
  const failed = [];
  const changedOptIn = [];

  const recordFailure = (result, fallbackLabel) => {
    const label = result.label ?? fallbackLabel;
    if (result.reason === 'locked') {
      locked.push(label);
    } else if (result.reason === 'always') {
      always.push(label);
    } else {
      failed.push(label);
    }
  };

  for (const target of targets) {
    if (target.type === 'always') {
      always.push(commandLabel(target.commandId));
      continue;
    }
    if (target.type === 'command') {
      const result = store.setCommand(groupId, target.commandId, enabled, actor);
      if (!result.ok) {
        recordFailure(result, commandLabel(target.commandId));
        continue;
      }
      (result.changed ? changed : unchanged).push(
        result.label ?? commandLabel(target.commandId),
      );
      continue;
    }
    const moduleIds =
      target.type === 'group'
        ? target.moduleIds
        : target.type === 'module'
          ? [target.module.id]
          : [];
    for (const moduleId of moduleIds) {
      const result = store.setModule(groupId, moduleId, enabled, actor);
      if (!result.ok) {
        recordFailure(result, moduleLabel(moduleId));
        continue;
      }
      const label = result.label ?? moduleLabel(moduleId);
      if (result.changed) {
        changed.push(label);
        if (enabled && optInHint(moduleId)) {
          changedOptIn.push(label);
        }
      } else {
        unchanged.push(label);
      }
    }
  }

  const lines = [];
  if (changed.length > 0) {
    lines.push(`已${enabled ? '打开' : '关闭'}本群 ${changed.length} 项：${changed.join('、')}。`);
  }
  if (locked.length > 0) {
    lines.push(`由机器人管理员锁定，未修改：${locked.join('、')}。`);
  }
  if (always.length > 0) {
    lines.push(`常开功能不受影响：${always.join('、')}。`);
  }
  if (failed.length > 0) {
    lines.push(`未能修改：${failed.join('、')}。`);
  }
  if (unchanged.length > 0) {
    const text =
      unchanged.length <= 6
        ? unchanged.join('、')
        : `${unchanged.slice(0, 6).join('、')} 等 ${unchanged.length} 项`;
    lines.push(`未改动（本来就是${enabled ? '开' : '关'}的）：${text}。`);
  }
  if (unknown.length > 0) {
    lines.push(`${unknownReply(unknown)}已跳过，不影响其它项。`);
  }
  if (changed.length > 0) {
    lines.push('发送「/模块」查看当前状态。');
  }
  if (changedOptIn.length > 0) {
    lines.push('玩家进出播报、服务器消息还需要机器人运维开启同步后才会生效。');
  }
  if (lines.length === 0) {
    lines.push(`这些项目本来就是${enabled ? '开' : '关'}的。`);
  }
  return lines.join('\n');
}

function applyBulk({ target, enabled, groupId, actor, store }) {
  const changed = [];
  const unchanged = [];
  const locked = [];
  const failed = [];
  const enabledOptIn = [];
  for (const moduleId of target.moduleIds) {
    const result = store.setModule(groupId, moduleId, enabled, actor);
    if (!result.ok) {
      if (result.reason === 'locked') {
        locked.push(result.label ?? moduleLabel(moduleId));
      } else if (result.reason !== 'always') {
        failed.push(result.label ?? moduleLabel(moduleId));
      }
      continue;
    }
    if (result.changed) {
      changed.push(result.label ?? moduleLabel(moduleId));
      if (enabled && optInHint(moduleId)) {
        enabledOptIn.push(result.label ?? moduleLabel(moduleId));
      }
    } else {
      unchanged.push(result.label ?? moduleLabel(moduleId));
    }
  }
  const title = bulkTitle(target);
  const lines = [];
  if (changed.length > 0) {
    lines.push(
      title
        ? `已${enabled ? '打开' : '关闭'}本群${title} ${changed.length} 项：${changed.join('、')}。`
        : `已${enabled ? '打开' : '关闭'}本群 ${changed.length} 项：${changed.join('、')}。`,
    );
  }
  if (locked.length > 0) {
    lines.push(`由机器人管理员锁定，未修改：${locked.join('、')}。`);
  }
  if (failed.length > 0) {
    lines.push(`未能修改：${failed.join('、')}。`);
  }
  if (target.group === 'all' && !enabled) {
    lines.push('「使用说明」常开，不受影响。');
  }
  if (changed.length === 0 && locked.length === 0 && failed.length === 0) {
    lines.push(
      title
        ? `本群${title}本来就是${enabled ? '开' : '关'}的。`
        : `本群可调整的功能本来就是${enabled ? '开' : '关'}的。`,
    );
  } else {
    if (unchanged.length > 0) {
      lines.push(`另有 ${unchanged.length} 项本来就是${enabled ? '开' : '关'}的，无需改动。`);
    }
    lines.push('发送「/模块」查看当前状态。');
  }
  if (enabledOptIn.length > 0) {
    lines.push('玩家进出播报、服务器消息还需要机器人运维开启同步后才会生效。');
  }
  return lines.join('\n');
}

function bulkTitle(target) {
  if (target.group === 'ask') {
    return ASK_GROUP_LABEL;
  }
  if (target.group === 'commands') {
    return '指令';
  }
  if (target.group === 'ask.lindong') {
    return target.label ?? '临东服';
  }
  // 全开/全关用“X 项”的计一格式，不加组名。
  return '';
}

function describeChange(result, enabled, fallbackLabel) {
  if (!result.ok) {
    return describeFailure(result);
  }
  const label = result.label ?? fallbackLabel;
  if (!result.changed) {
    return `「${label}」本来就是${enabled ? '开' : '关'}的。`;
  }
  const undo = `发送「/模块 ${enabled ? '关' : '开'} ${label}」可恢复。`;
  return `已${enabled ? '打开' : '关闭'}本群的「${label}」。${undo}`;
}

function describeFailure(result) {
  if (result.reason === 'locked') {
    return `「${result.label ?? '该项'}」由机器人管理员锁定，群里不能修改。`;
  }
  if (result.reason === 'always') {
    return `「${result.label ?? '该项'}」是常开功能，不能关闭。`;
  }
  return '没有识别出要修改的模块。发送「/模块」查看可调整的项。';
}

function unknownReply(unknown) {
  if (unknown.length === 1) {
    return `没有「${unknown[0]}」这个模块或指令。发送「/模块」查看可调整的项。`;
  }
  return `没有「${unknown.join('」「')}」这些模块或指令。发送「/模块」查看可调整的项。`;
}

function optInHint(moduleId) {
  if (moduleId === 'playerEvents') {
    return '\n机器人侧开启玩家同步后，进服/退服变化才会发到本群。';
  }
  if (moduleId === 'serverMessages') {
    return '\n机器人侧开启服务器事件同步后，聊天消息才会发到本群。';
  }
  return '';
}

function describeTarget(target, store, groupId) {
  const policy = store.resolve(groupId);
  if (target.type === 'always') {
    return `「${commandLabel(target.commandId)}」是常开功能，不能关闭。`;
  }
  if (target.type === 'group') {
    return describePolicy(policy);
  }
  if (target.type === 'module') {
    const definition = target.module;
    const enabled = Boolean(policy.modules[definition.id]);
    const locked = store.isLocked(policy, definition.id);
    const lines = [
      `「${definition.label}」：${definition.id === 'ask.basics' ? '常开' : enabled ? '开' : '关'}${
        locked ? '（锁定）' : ''
      }`,
      `包含：${definition.description}`,
    ];
    if (definition.commands?.length) {
      lines.push(
        `指令：${definition.commands
          .map(
            (commandId) =>
              `${commandLabel(commandId)}${policy.commands[commandId] ? '' : '（关）'}`,
          )
          .join('、')}`,
      );
    }
    if (policy.updatedAt) {
      lines.push(`最后修改：${formatTime(policy.updatedAt)}（${policy.updatedBy || '未知'}）`);
    }
    return lines.join('\n');
  }
  if (target.type === 'command') {
    const enabled = policy.commands[target.commandId] !== false;
    const moduleEnabled = policy.modules[target.moduleId] !== false;
    const lines = [
      `「${commandLabel(target.commandId)}」：${enabled ? '开' : '关'}`,
      `所属模块：${moduleLabel(target.moduleId)}（${moduleEnabled ? '开' : '关'}）`,
    ];
    return lines.join('\n');
  }
  return '没有识别出这个模块。';
}

export function canEdit(context, config, store, groupId) {
  if (context?.kind !== 'group' || !groupId) {
    return false;
  }
  const editors = config?.modules?.editors ?? ['owner', 'admin'];
  const role = normalizeRole(context.role);
  if (role !== 'unknown' && editors.includes(role)) {
    return true;
  }
  const admins = config?.modules?.admins;
  if (admins && context.userId) {
    if (admins.has(`${groupId}:${context.userId}`)) {
      return true;
    }
    const key = store.findGroupKey(groupId);
    if (key && admins.has(`${key}:${context.userId}`)) {
      return true;
    }
    const legacy = store.aliases?.get(groupId);
    if (legacy && admins.has(`${legacy}:${context.userId}`)) {
      return true;
    }
  }
  return false;
}

function permissionDenied(context) {
  if (normalizeRole(context?.role) === 'unknown') {
    return '暂时无法确认你的群身份，请联系机器人管理员调整本群开关。';
  }
  return '只有群主或管理员可以调整本群功能开关。';
}

function normalizeRole(value) {
  const role = String(value ?? '').toLowerCase();
  return role === 'owner' || role === 'admin' || role === 'member' ? role : 'unknown';
}

function normalizeAction(value) {
  const text = String(value ?? '').toLowerCase();
  if (['开', '开启', '打开', '启用', 'on', 'enable'].includes(text)) {
    return 'toggle';
  }
  if (['关', '关闭', '停用', 'off', 'disable'].includes(text)) {
    return 'toggle';
  }
  if (['详情', '详细', 'detail', 'info', '状态'].includes(text)) {
    return 'detail';
  }
  if (['恢复默认', '默认', '重置', 'reset', 'default'].includes(text)) {
    return 'reset';
  }
  if (['帮助', 'help', '用法', '?', '？'].includes(text)) {
    return 'help';
  }
  return 'detail';
}

/** 返回 true 表示“开启”，false 表示“关闭”；只在 toggle 动作里调用。 */
function normalizeToggle(value) {
  const text = String(value ?? '').toLowerCase();
  return ['开', '开启', '打开', '启用', 'on', 'enable'].includes(text);
}

/**
 * `/模块 全关`、`/模块 全部开启` 这类整体动作。
 * 只认整条参数完全匹配，避免把“关 全部”之类的普通多目标误判成批量动作。
 */
function parseBulkToggle(rawArgs) {
  const compact = String(rawArgs ?? '')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (!BULK_TOGGLE_ACTIONS.has(compact)) {
    return null;
  }
  return { enabled: BULK_TOGGLE_ACTIONS.get(compact) };
}

function actorOf(context) {
  return {
    role: normalizeRole(context?.role),
    name: String(context?.userName ?? '').slice(0, 40),
    openId: String(context?.userId ?? ''),
  };
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}
