import { askAssistant } from './assistant-client.mjs';
import { composeAnswer, prepareAnswerText, splitText } from './answer.mjs';
import { renderCardPng } from './card-render.mjs';
import { extractBilibiliUrl, fetchBilibiliVideo, formatBilibiliVideo } from './bilibili.mjs';
import { condenseWithModel } from './condense.mjs';
import {
  commandHelpText,
  handleCommand,
  parseIncomingCommand,
  splitMultiCommandText,
} from './commands.mjs';
import { CommunityStore, shanghaiDateKey } from './community.mjs';
import { GroupModuleStore } from './group-modules.mjs';
import { HintThrottle } from './hints.mjs';
import { pickReferenceImage } from './images.mjs';
import { MaterialSourceStore } from './material-sources.mjs';
import { handleModuleCommand } from './module-command.mjs';
import { hasPendingMetroChoice } from './metro.mjs';
import {
  buildHelpText,
  commandLabel,
  LINDONG_SCOPE_IDS,
  moduleById,
  moduleLabel,
} from './modules.mjs';
import { loadGroupNotices, resolveGroupNotice } from './notices.mjs';
import { AdminActivityNotifier, AdminActivityStore } from './admin-activity.mjs';
import { OpsRecipientStore, OpsReminder, OpsReminderStore } from './ops-reminder.mjs';
import { startEventBridge } from './event-bridge.mjs';
import { PlayerEventMonitor } from './player-events.mjs';
import { QqLinkClient } from './ldpass-link.mjs';
import { GroupLinkTokenStore, extractTokenFromUrl } from './group-link.mjs';
import { maskOpenId } from './log.mjs';
import { QuickLinkFlow, quickLinkCommand } from './quick-link.mjs';
import { getBotVersion } from './version.mjs';
import { handleSignageCommand } from './signage.mjs';
import {
  classifyCommand,
  ConversationQueue,
  ConversationStore,
  RecentSet,
  SlidingWindowLimiter,
} from './conversation.mjs';

/** 被动回复上限：群聊 5 次、单聊 4 次，包含先发的那条提示。 */
const MAX_GROUP_REPLIES = 5;
const MAX_C2C_REPLIES = 4;
/** 一条消息最多合并执行的斜杠指令数；超过时整条提示拆开发送，避免回复又长又乱。 */
const MAX_MULTI_COMMANDS = 5;

/**
 * 事件处理层：把 QQ 群 @ 消息和单聊消息翻译成一次问一问请求，再把回答切段回复。
 * 所有 QQ 接口错误都只影响当前这条消息，不能把网关或进程带崩。
 */
export class QQBot {
  constructor({
    api,
    config,
    logger,
    assistant = askAssistant,
    condense = condenseWithModel,
    command = handleCommand,
    cardRenderer = renderCardPng,
    community,
    queue,
    store,
    groupLinkTokens,
    moduleStore,
    materialSourceStore,
    signage = handleSignageCommand,
  } = {}) {
    this.api = api;
    this.config = config;
    this.logger = logger;
    this.assistant = assistant;
    this.condense = condense;
    this.command = command;
    this.cardRenderer = cardRenderer;
    this.linkClient = new QqLinkClient({
      baseUrl: config.link?.baseUrl,
      secret: config.link?.secret,
      timeoutMs: config.link?.timeoutMs,
      logger,
    });
    this.groupLinkTokens =
      groupLinkTokens ??
      new GroupLinkTokenStore({
        ttlMs: config.link?.groupTokenTtlMs,
        maxEntries: config.link?.groupTokenCacheMax,
      });
    this.quickLink = new QuickLinkFlow({ config, client: this.linkClient, logger });
    this.accountContextCache = new Map();
    this.community =
      community ??
      new CommunityStore({
        path: config.statePath,
        fortuneTextsPath: config.fortuneTextsPath,
        logger,
      });
    this.store = store ?? new ConversationStore();
    this.queue =
      queue ??
      new ConversationQueue({
        maxGlobal: config.qq?.maxConcurrency ?? 3,
        maxPendingPerKey: 2,
        logger,
      });
    this.userLimiter = new SlidingWindowLimiter({ limit: config.qq.userQpm });
    this.groupLimiter = new SlidingWindowLimiter({ limit: config.qq.groupQpm });
    this.groupNotices = loadGroupNotices(config.groupNoticesPath);
    this.moduleStore =
      moduleStore ??
      new GroupModuleStore({
        path: config.modules?.path ?? '',
        auditPath: config.modules?.auditPath ?? '',
        aliases: config.qq?.groupAliases ?? new Map(),
        logger,
      });
    this.hints = new HintThrottle({ ttlMs: config.modules?.hintTtlMs ?? 600_000 });
    this.materialSourceStore =
      materialSourceStore ??
      new MaterialSourceStore({
        path: config.materials?.sourcePath ?? '',
        logger,
      });
    this.opsRecipients = new OpsRecipientStore({
      path: config.ops?.recipientPath ?? '',
      logger,
    });
    this.opsStore = new OpsReminderStore({
      path: config.ops?.statePath ?? '',
      logger,
    });
    this.opsReminder = new OpsReminder({
      store: this.opsStore,
      recipientStore: this.opsRecipients,
      api: this.api,
      logger,
    });
    this.adminActivity = new AdminActivityNotifier({
      store: new AdminActivityStore({
        path: config.adminActivity?.statePath ?? '',
        logger,
      }),
      // 发送失败的后台动态与运维提醒共用 pending，私聊 /运维 一次补发。
      pendingStore: this.opsStore,
      recipientStore: this.opsRecipients,
      api: this.api,
      logger,
    });
    this.signage = signage;
    this.toggleLimiter = {
      user: new SlidingWindowLimiter({ limit: 5 }),
      group: new SlidingWindowLimiter({ limit: 20 }),
    };
    this.bridgeTargets = new Set(config.events?.groupMap?.values?.() ?? []);
    this.bridgeSeen = new RecentSet();
    this.eventBridge = null;
    this.playerEvents = new PlayerEventMonitor({
      baseUrl: config.yct.baseUrl,
      intervalMs: config.reply.playerPollMs,
      logger,
      onEvent: (event) => this.broadcastPlayerEvent(event),
    });
    this.answerSeen = new RecentSet();
    this.statsSeen = new RecentSet();
    this.warnedFullMessage = false;
    this.warnedMissingRole = new Set();
    this.seenGroups = new Set();
  }

  async init() {
    await this.community.load();
    if (this.config.reply.playerEvents) {
      if (!this.playerEvents.enabled) {
        this.logger.warn(
          'QQ_BOT_PLAYER_EVENTS 已开启，但 YCT_BASE_URL 为空，玩家进出轮询不会启动。',
        );
      } else {
        this.playerEvents.start();
        const targets = this.resolveBroadcastGroups('playerEvents');
        this.logger.info(
          targets.length > 0
            ? `玩家进出轮询已启动：当前 ${targets.length} 个群开启播报，间隔 ${this.config.reply.playerPollMs}ms。`
            : '玩家进出轮询已启动；当前没有群开启玩家进出播报，群管理员可用 /模块 开 玩家进出播报。',
        );
      }
    } else if (this.moduleStore.listEnabledGroups('playerEvents').length > 0) {
      this.logger.warn(
        '有群开启了玩家进出播报，但 QQ_BOT_PLAYER_EVENTS=0，轮询不会启动；请让机器人运维打开全局开关。',
      );
    }
    if (
      this.config.events?.port === 0 &&
      this.moduleStore.listEnabledGroups('serverMessages').length > 0
    ) {
      this.logger.warn(
        '有群开启了服务器消息，但 QQ_BOT_EVENT_PORT=0，事件桥不会启动；请让机器人运维打开事件桥。',
      );
    }
    if (this.config.events?.port > 0) {
      this.eventBridge = await startEventBridge({
        port: this.config.events.port,
        bind: this.config.events.bind,
        token: this.config.events.token,
        opsToken: this.config.ops?.token ?? '',
        adminActivityToken: this.config.adminActivity?.token ?? '',
        info: {
          version: getBotVersion(),
          startedAt: new Date().toISOString(),
        },
        logger: this.logger,
        onOneBotEvent: (event) => this.handleOneBotEvent(event),
        onServerEvent: (event) => this.handleServerEvent(event),
        onOpsEvent: (event) => this.opsReminder.handle(event),
        onAdminActivityEvent: (event) => this.adminActivity.handle(event),
      });
    }
  }

  async flush() {
    this.playerEvents.stop();
    this.quickLink.store.clear();
    if (this.eventBridge) {
      await this.eventBridge.close();
      this.eventBridge = null;
    }
    await this.community.flush();
  }

  /** 取一个群的有效开关；单聊不读群配置，沿用注册表默认值。 */
  policyFor(context) {
    if (context?.kind !== 'group' || !context.groupId) {
      return this.moduleStore.resolve('');
    }
    this.moduleStore.reloadIfChanged();
    return this.moduleStore.resolve(context.groupId);
  }

  canUseCommand(policy, commandId) {
    return this.moduleStore.isCommandEnabled(policy, commandId);
  }

  /** 事件类功能（进退群提示）按群判断，没有模块配置时默认开启。 */
  groupModuleEnabled(groupId, moduleId) {
    if (!groupId) {
      return false;
    }
    const policy = this.policyFor({ kind: 'group', groupId });
    return policy.modules?.[moduleId] !== false;
  }

  /**
   * 机器人加入新群时写入一次新群预设（临东服四个范围关闭、现实查询和通用问答保留）。
   * 已有配置的群不覆盖；写入失败只记日志，不影响入群事件本身。
   */
  seedNewGroupPolicy(groupId) {
    if (!groupId) {
      return;
    }
    try {
      this.moduleStore.reloadIfChanged();
      const result = this.moduleStore.applyNewGroupDefaults(groupId, {
        role: 'system',
        name: 'GROUP_ADD_ROBOT',
      });
      if (result?.changed) {
        this.logger.info(`群 ${maskOpenId(groupId)} 已写入新群默认开关。`);
      } else if (result?.reason === 'configured') {
        this.logger.info(`群 ${maskOpenId(groupId)} 已有配置，加入事件不覆盖本群开关。`);
      }
    } catch (error) {
      this.logger.warn(`写入新群默认开关失败（群 ${maskOpenId(groupId)}）：`, error);
    }
  }

  /**
   * 事件广播目标：只取显式开启模块的群（含群里 /模块 开的）。
   * 环境变量里的旧群列表已废弃，避免“模块显示关但仍在发消息”。
   */
  resolveBroadcastGroups(moduleId) {
    this.moduleStore.reloadIfChanged();
    return this.moduleStore.listEnabledGroups(moduleId);
  }

  /** 问一问能力位：不包含群 id，网页端只看到“哪些范围开着”。 */
  askCapabilities(policy) {
    const capabilities = {
      server: true,
      transit: true,
      operations: true,
      map: true,
      reality: true,
      general: true,
    };
    for (const capability of Object.keys(capabilities)) {
      capabilities[capability] = policy.modules?.[`ask.${capability}`] !== false;
    }
    return capabilities;
  }

  /**
   * 只有群里有问一问范围被关闭时才延迟“正在查资料”：
   * 被范围拦截的回复是秒回的，先发提示再没下文会让成员以为机器人坏了。
   */
  shouldDeferAck(policy) {
    return Object.values(this.askCapabilities(policy)).some((enabled) => enabled === false);
  }

  scopeModuleFromReason(reasonCode) {
    if (
      typeof reasonCode !== 'string' ||
      !reasonCode.startsWith('group_scope.') ||
      !reasonCode.endsWith('_disabled')
    ) {
      return '';
    }
    const capability = reasonCode.slice('group_scope.'.length, -'_disabled'.length);
    const moduleId = `ask.${capability}`;
    return moduleById.has(moduleId) ? moduleId : '';
  }

  scopeBlockText(moduleId, policy) {
    const label = moduleLabel(moduleId);
    const subject = label.endsWith('问答') ? label : `「${label}」问答`;
    if (this.moduleStore.isLocked(policy, moduleId)) {
      return `本群未开启${subject}，该项由机器人管理员锁定。`;
    }
    return `本群未开启${subject}。群主或管理员可以 @我 发送 /模块 开启。`;
  }

  async replyDisabledHint(target, messageId, key, text) {
    if (this.config.modules?.hints === false) {
      return false;
    }
    if (!this.hints.shouldSend(`${target.openid}:${key}`)) {
      return false;
    }
    await this.safeReply(target, messageId, 1, text);
    return true;
  }

  /**
   * 排障探针：QQ_BOT_TRACE=1 时把每条网关事件打一行。
   * 放在所有过滤之前，所以“有 trace 没回答”= 机器人收到了但被后面某步拦下，
   * “没有 trace”= 事件根本没到进程，可以直接去查平台侧。
   */
  traceEvent(type, data) {
    if (!this.config.qq?.trace) {
      return;
    }
    const groupId =
      data.group_openid ??
      data.group?.openid ??
      (typeof data.group_id === 'string' ? data.group_id : '');
    const userId =
      data.author?.member_openid ??
      data.author?.user_openid ??
      data.author?.id ??
      data.member_openid ??
      data.user_openid ??
      data.openid ??
      '';
    const content = typeof data.content === 'string' ? data.content : '';
    const attachments = Array.isArray(data.attachments) ? data.attachments.length : 0;
    this.logger.info(
      `[trace] ${type} msg=${data.id ?? '-'} group=${maskOpenId(groupId)} ` +
        `user=${maskOpenId(userId)} role=${data.author?.member_role ?? '-'} ` +
        `len=${content.length} att=${attachments}`,
    );
  }

  async handleEvent(type, data) {
    if (!data || typeof data !== 'object') {
      return;
    }
    this.traceEvent(type, data);
    // QQ 把戳一戳也推到群 @ 事件；只看顶层消息类型，不能按正文匹配或误伤引用。
    if (
      (type === 'GROUP_AT_MESSAGE_CREATE' || type === 'GROUP_MESSAGE_CREATE') &&
      (data.message_type === 104 || (data.message_type == null && data.nudge?.action))
    ) {
      this.logger.debug(`群聊戳一戳，忽略（msg=${data.id ?? '-'}）。`);
      return;
    }
    switch (type) {
      case 'GROUP_AT_MESSAGE_CREATE':
        this.recordGroupStats(data, hasMessageReference(data) ? 'reply' : 'at');
        if (isGroupReplyWithoutAt(data)) {
          this.logger.debug(`群消息仅引用回复、未 @ 机器人，忽略（msg=${data.id ?? '-'}）。`);
          return;
        }
        if (!this.answerSeen.add(messageDedupeKey(data))) {
          this.logger.debug(`重复推送的消息 ${data.id}，忽略。`);
          return;
        }
        await this.handleGroupMessage(data);
        return;
      case 'C2C_MESSAGE_CREATE': {
        const c2cUserId = data.author?.user_openid ?? data.author?.id ?? '';
        if (c2cUserId) {
          this.opsRecipients.remember(c2cUserId, { source: 'message' });
        }
        if (!this.answerSeen.add(messageDedupeKey(data))) {
          this.logger.debug(`重复推送的消息 ${data.id}，忽略。`);
          return;
        }
        await this.handleC2CMessage(data);
        return;
      }
      case 'GROUP_MESSAGE_CREATE':
        this.recordGroupStats(data, 'all');
        if (!this.warnedFullMessage) {
          this.warnedFullMessage = true;
          this.logger.info(
            '收到 GROUP_MESSAGE_CREATE（接收所有群消息）：已计入发言统计，但不会逐条回答。',
          );
        }
        return;
      case 'GROUP_ADD_ROBOT': {
        const addedGroupId =
          (typeof data.group_openid === 'string' && data.group_openid) ||
          (typeof data.group_id === 'string' && data.group_id) ||
          '';
        this.logger.info(
          `机器人被添加到群 ${maskOpenId(addedGroupId)}；` +
            '如需限制范围，请从开放平台复制该群 group_openid 写入 QQ_BOT_GROUP_ALLOWLIST。',
        );
        this.seedNewGroupPolicy(addedGroupId);
        return;
      }
      case 'GROUP_MEMBER_ADD':
        await this.sendMemberNotice('welcome', data);
        return;
      case 'GROUP_MEMBER_REMOVE': {
        const memberId = memberOpenId(data);
        const operatorId =
          typeof data.operator_openid === 'string'
            ? data.operator_openid
            : typeof data.operator_id === 'string'
              ? data.operator_id
              : '';
        await this.sendMemberNotice(operatorId && operatorId !== memberId ? 'kick' : 'leave', data);
        return;
      }
      case 'GROUP_DEL_ROBOT':
        this.logger.info(`机器人被移出群 ${maskOpenId(data.group_openid)}。`);
        return;
      case 'FRIEND_ADD': {
        const friendOpenId = data.openid ?? data.user_openid ?? '';
        if (friendOpenId) {
          this.opsRecipients.remember(friendOpenId, { source: 'friend_add' });
        }
        this.logger.info(`用户 ${maskOpenId(friendOpenId)} 添加了机器人。`);
        return;
      }
      default:
        this.logger.debug(`忽略事件 ${type}。`);
    }
  }

  async broadcastPlayerEvent(event) {
    const template =
      event.type === 'join' ? this.config.reply.playerJoinText : this.config.reply.playerLeaveText;
    const content = template.replaceAll('{name}', event.name);
    const groups = this.resolveBroadcastGroups('playerEvents');
    if (groups.length === 0) {
      this.logger.debug('没有群开启玩家进出播报，跳过。');
      return;
    }
    for (const groupId of groups) {
      try {
        await this.api.sendGroupMessage(groupId, { content, msg_type: 0 });
        this.logger.info(
          `玩家${event.type === 'join' ? '进服' : '退服'}提示已发送到群 ${maskOpenId(groupId)}。`,
        );
      } catch (error) {
        this.logger.warn(`玩家${event.type === 'join' ? '进服' : '退服'}提示发送失败：`, error);
      }
    }
  }

  async sendMemberNotice(kind, data) {
    const groupId =
      (typeof data.group_openid === 'string' && data.group_openid) ||
      (typeof data.group_id === 'string' && data.group_id) ||
      (typeof data.group?.openid === 'string' && data.group.openid) ||
      '';
    if (!groupId) {
      return;
    }
    if (this.config.qq.groupAllowlist.size > 0 && !this.config.qq.groupAllowlist.has(groupId)) {
      return;
    }
    if (!this.groupModuleEnabled(groupId, 'notices')) {
      this.logger.debug(`群 ${maskOpenId(groupId)} 未开启进退群提示，跳过。`);
      return;
    }
    const id = memberOpenId(data);
    const name =
      data.member_nickname ||
      data.author?.member_nickname ||
      data.member?.nickname ||
      data.nickname ||
      '';
    const text = resolveGroupNotice(this.groupNotices, groupId, kind, {
      name: String(name),
      id,
      group: this.groupNotices.groups[groupId]?.name ?? groupId,
    });
    const noticeGroupId = this.config.qq.groupAliases?.get(groupId) ?? groupId;
    const aliasedText = text
      ? text
      : resolveGroupNotice(this.groupNotices, noticeGroupId, kind, {
          name: String(name),
          id,
          group: this.groupNotices.groups[noticeGroupId]?.name ?? noticeGroupId,
        });
    if (!aliasedText) {
      return;
    }
    try {
      await this.api.sendGroupMessage(groupId, { content: aliasedText, msg_type: 0 });
      this.logger.info(`已发送群 ${maskOpenId(groupId)} 的 ${kind} 提示。`);
    } catch (error) {
      this.logger.warn(`发送群 ${maskOpenId(groupId)} 的 ${kind} 提示失败：`, error);
    }
  }

  async handleOneBotEvent(event) {
    if (!event || typeof event !== 'object') {
      return;
    }
    if (event.self_id && String(event.user_id) === String(event.self_id)) {
      return;
    }
    const sourceGroupId = String(event.group_id ?? '');
    if (!sourceGroupId) {
      return;
    }
    const targetGroupId =
      this.config.events.groupMap.get(sourceGroupId) ??
      (this.bridgeTargets.has(sourceGroupId) ? sourceGroupId : '');
    if (!targetGroupId) {
      return;
    }

    if (event.post_type === 'message' && event.message_type === 'group') {
      const messageId = String(event.message_id ?? '');
      if (messageId && !this.bridgeSeen.add(messageId)) {
        return;
      }
      const userId = String(event.user_id ?? '');
      if (!userId) {
        return;
      }
      this.community.recordMessage({
        groupId: targetGroupId,
        userId,
        name: event.sender?.card || event.sender?.nickname || userId,
        date: shanghaiDateKey(),
        source: 'all',
      });
      return;
    }

    if (event.post_type === 'notice') {
      const kind =
        event.notice_type === 'group_increase'
          ? 'welcome'
          : event.notice_type === 'group_decrease'
            ? event.sub_type === 'kick'
              ? 'kick'
              : 'leave'
            : '';
      if (!kind) {
        return;
      }
      if (!this.groupModuleEnabled(targetGroupId, 'notices')) {
        this.logger.debug(`群 ${maskOpenId(targetGroupId)} 未开启进退群提示，跳过。`);
        return;
      }
      const text = resolveGroupNotice(this.groupNotices, sourceGroupId, kind, {
        name: event.sender?.card || event.sender?.nickname || String(event.user_id ?? ''),
        id: String(event.user_id ?? ''),
        group: this.groupNotices.groups[sourceGroupId]?.name ?? sourceGroupId,
      });
      if (text) {
        await this.sendActiveText(targetGroupId, text);
      }
    }
  }

  async handleServerEvent(event) {
    if (!event || typeof event !== 'object') {
      return;
    }
    const type = String(event.type ?? '');
    const player = String(event.player ?? event.name ?? '').trim();
    const message = String(event.message ?? '').trim();
    let content = '';
    if (type === 'chat' || type === 'server_chat') {
      if (!player || !message) {
        return;
      }
      content = `💬 ${player}：${message.slice(0, 200)}`;
    } else if (type === 'join' || type === 'player_join' || type === 'server_join') {
      if (!player) {
        return;
      }
      content = this.config.reply.playerJoinText.replaceAll('{name}', player);
    } else if (type === 'leave' || type === 'player_leave' || type === 'server_leave') {
      if (!player) {
        return;
      }
      content = this.config.reply.playerLeaveText.replaceAll('{name}', player);
    }
    if (!content) {
      return;
    }

    const playerBroadcast =
      type === 'join' ||
      type === 'player_join' ||
      type === 'server_join' ||
      type === 'leave' ||
      type === 'player_leave' ||
      type === 'server_leave';
    const moduleId = playerBroadcast ? 'playerEvents' : 'serverMessages';
    const groups = this.resolveBroadcastGroups(moduleId);
    if (groups.length === 0) {
      this.logger.debug(`没有群开启${playerBroadcast ? '玩家进出播报' : '服务器消息'}，跳过。`);
      return;
    }
    for (const groupId of groups) {
      await this.sendActiveText(groupId, content);
    }
  }

  async sendActiveText(groupId, content) {
    try {
      await this.api.sendGroupMessage(groupId, { content, msg_type: 0 });
      this.logger.info(`事件消息已发送到群 ${maskOpenId(groupId)}。`);
      return true;
    } catch (error) {
      this.logger.warn(`事件消息发送失败（群 ${maskOpenId(groupId)}）：`, error);
      return false;
    }
  }

  recordGroupStats(data, source) {
    const groupId = typeof data.group_openid === 'string' ? data.group_openid : '';
    const userId = data.author?.member_openid ?? data.author?.id ?? '';
    if (!groupId || !userId || data.author?.bot) {
      return;
    }
    // 事件桥接管了这些群的全部消息时，避免官方 @ 事件与 OneBot 事件重复计数。
    if (this.eventBridge && this.bridgeTargets.has(groupId)) {
      return;
    }
    if (this.config.qq.groupAllowlist.size > 0 && !this.config.qq.groupAllowlist.has(groupId)) {
      return;
    }
    if (!this.statsSeen.add(messageDedupeKey(data))) {
      return;
    }
    this.community.recordMessage({
      groupId,
      userId,
      name: userDisplayName(data),
      date: shanghaiDateKey(),
      source,
    });
  }

  async handleGroupMessage(data) {
    const groupOpenid = typeof data.group_openid === 'string' ? data.group_openid : '';
    // 群绑定只认事件里的 member_openid；这里单独保留严格值，不回退 user_openid。
    const memberOpenId =
      typeof data.author?.member_openid === 'string' ? data.author.member_openid : '';
    const userId = memberOpenId || data.author?.id || '';
    if (!groupOpenid || !userId) {
      if (this.config.qq?.trace) {
        this.logger.info(
          `[trace] 丢弃：群消息缺少 group_openid 或成员 id（msg=${data.id ?? '-'}，` +
            `group=${maskOpenId(groupOpenid)}）`,
        );
      }
      return;
    }
    if (!this.seenGroups.has(groupOpenid)) {
      this.seenGroups.add(groupOpenid);
      this.logger.info(
        `首次收到群 ${maskOpenId(groupOpenid)} 的消息；` +
          '如需限制范围，请从开放平台复制该群 group_openid 写入 QQ_BOT_GROUP_ALLOWLIST。',
      );
    }
    if (this.config.qq.groupAllowlist.size > 0 && !this.config.qq.groupAllowlist.has(groupOpenid)) {
      if (this.config.qq?.trace) {
        this.logger.info(
          `[trace] 丢弃：群 ${maskOpenId(groupOpenid)} 不在白名单（msg=${data.id ?? '-'}）`,
        );
      }
      this.logger.debug(`群 ${maskOpenId(groupOpenid)} 不在白名单，忽略。`);
      return;
    }

    const target = { kind: 'group', openid: groupOpenid };
    const role = normalizeMemberRole(data.author?.member_role);
    if (role === 'unknown' && !this.warnedMissingRole.has(groupOpenid)) {
      this.warnedMissingRole.add(groupOpenid);
      this.logger.warn(
        `群 ${maskOpenId(groupOpenid)} 的事件没有 member_role，/模块 将无法确认群主或管理员；` +
          '请确认机器人事件版本，必要时用 QQ_BOT_MODULE_ADMINS 兜底。',
      );
    }
    await this.handleIncoming({
      target,
      userId,
      conversationKey: `group:${groupOpenid}:${userId}`,
      data,
      maxReplies: MAX_GROUP_REPLIES,
      context: {
        kind: 'group',
        eventType: 'GROUP_AT_MESSAGE_CREATE',
        trigger: hasMessageReference(data) ? 'reply' : 'at',
        groupId: groupOpenid,
        userId,
        memberOpenId,
        userName: userDisplayName(data),
        role,
        date: shanghaiDateKey(),
      },
    });
  }

  async handleC2CMessage(data) {
    const userId = data.author?.user_openid ?? data.author?.id ?? '';
    if (!userId) {
      return;
    }
    this.opsRecipients.remember(userId, { source: 'message' });
    if (isOpsStatusCommand(normalizeQuestion(data))) {
      await this.replyOpsStatus(userId, data);
      return;
    }
    const target = { kind: 'c2c', openid: userId };
    await this.handleIncoming({
      target,
      userId,
      conversationKey: `c2c:${userId}`,
      data,
      maxReplies: MAX_C2C_REPLIES,
      context: {
        kind: 'c2c',
        eventType: 'C2C_MESSAGE_CREATE',
        userId,
        userName: userDisplayName(data),
        date: shanghaiDateKey(),
      },
    });
  }

  /** 私聊发送 /运维：补发主动消息失败时暂存的通知，不依赖主动消息权限。 */
  async replyOpsStatus(userId, data) {
    const messageId = typeof data?.id === 'string' ? data.id : '';
    if (!messageId) {
      return;
    }
    const pending = this.opsReminder.listPending(userId);
    if (pending.length === 0) {
      await this.safeReply(
        { kind: 'c2c', openid: userId },
        messageId,
        1,
        '当前没有待补发的提醒。发送 /版本 可以查看当前版本。',
      );
      return;
    }
    let content = '【补发提醒】';
    const included = [];
    const more = '\n\n还有未补发的提醒，请再次发送 /运维。';
    for (const item of pending) {
      const next = `${content}\n\n${item.content}`;
      if (next.length + more.length > 1800) {
        content += more;
        break;
      }
      content = next;
      included.push(item.id);
    }
    try {
      await this.safeReply({ kind: 'c2c', openid: userId }, messageId, 1, content);
      this.opsReminder.removePending(included);
    } catch {
      this.logger.warn('补发提醒失败，已保留待补发记录。');
    }
  }

  async handleIncoming({ target, userId, conversationKey, data, maxReplies, context }) {
    const messageId = typeof data.id === 'string' ? data.id : '';
    const incoming = normalizeQuestion(data);
    if (!incoming) {
      await this.safeReply(target, messageId, 1, '目前只能回答文字问题，请直接输入文字再问我。');
      return;
    }

    const policy = this.policyFor(context);

    // 快速绑定仅在开关严格开启且整条消息精确匹配时进入，不参与批量指令或问答动作。
    const quickCommand =
      this.config.link?.quickEnabled === true ? quickLinkCommand(context.eventType, data) : '';
    if (quickCommand) {
      if (!this.canUseCommand(policy, quickCommand === 'prepare' ? 'bind' : 'confirm')) {
        await this.replyDisabledHint(
          target,
          messageId,
          'command:bind',
          '「绑定」在本群未开启。群主或管理员可以 @我 发送 /模块 开启。',
        );
        return;
      }
      const result = await this.quickLink.handle(quickCommand, context.eventType, data);
      let reply = result.reply;
      if (result.fallback) {
        // 直接复用旧 /绑定，包括群网页登录后回本群 /确认 的流程。
        const legacy = await this.runLocalCommand('/绑定', context, {
          linkClient: {
            enabled: this.linkClient.enabled,
            createToken: (openId) => this.linkClient.createToken(openId, { safe: true }),
            createGroupToken: (identity) =>
              this.linkClient.createGroupToken({ ...identity, safe: true }),
          },
        });
        reply = legacy?.reply || '请发送 /绑定 完成网页绑定。';
      }
      if (result.linked) this.accountContextCache.clear();
      try {
        await this.safeReply(target, messageId, 1, reply);
      } catch {
        this.logger.warn('快速绑定回复发送失败，未记录响应或身份信息。');
      }
      return;
    }

    const bilibiliUrl = extractBilibiliUrl(incoming);
    if (bilibiliUrl && this.config.reply.bilibili) {
      if (!policy.modules.bilibili) {
        await this.replyDisabledHint(
          target,
          messageId,
          'bilibili',
          '本群未开启 B 站链接解析。群主或管理员可以 @我 发送 /模块 开启。',
        );
        return;
      }
      const video = await fetchBilibiliVideo(bilibiliUrl);
      if (video) {
        await this.safeReply(target, messageId, 1, formatBilibiliVideo(video));
        if (video.cover && maxReplies > 1) {
          await this.sendImageUrl(target, messageId, 2, video.cover, {
            active: target.kind === 'group',
          });
        }
        return;
      }
    }

    // 批量输入逐段处理；未知段单独问答兜底，不重跑已经执行的指令。
    const multiCommands = this.splitMultiCommands(data);
    if (multiCommands) {
      const batch = await this.handleMultiCommands({
        segments: multiCommands,
        target,
        messageId,
        context,
        conversationKey,
        maxReplies,
      });
      if (batch?.fallback.length && batch.sent < maxReplies) {
        await this.enqueueAsk({
          target,
          messageId,
          userId,
          conversationKey,
          maxReplies,
          incoming: batch.fallback.join('\n'),
          startSeq: batch.sent,
        });
      }
      return;
    }

    const command = classifyCommand(incoming);
    if (command === 'reset') {
      this.store.reset(conversationKey);
      await this.safeReply(target, messageId, 1, '上下文已清空，可以开始新问题了。');
      return;
    }

    // 帮助常开且按本群开关生成；/模块 只改本群配置，不进入问一问。
    // 纯数字消息只在地铁跨城 pending 存在时交给地铁选择逻辑，避免劫持普通聊天。
    const numericMetroChoice = /^\d+$/u.test(incoming) && hasPendingMetroChoice(context);
    const parsed = numericMetroChoice
      ? { command: 'metroquery', args: incoming, label: incoming }
      : parseIncomingCommand(incoming);
    if (parsed && !parsed.unknown) {
      if (parsed.command === 'help') {
        await this.safeReply(target, messageId, 1, buildHelpText(policy, commandHelpText()));
        return;
      }
      if (parsed.command === 'modules') {
        const result = handleModuleCommand({
          args: parsed.args,
          context,
          store: this.moduleStore,
          config: this.config,
          limiter: this.toggleLimiter,
        });
        await this.safeReply(target, messageId, 1, clipCommandReply(result.reply));
        return;
      }
      if (!this.canUseCommand(policy, parsed.command)) {
        await this.replyDisabledHint(
          target,
          messageId,
          `command:${parsed.command}`,
          `「${commandLabel(parsed.command)}」在本群未开启。群主或管理员可以 @我 发送 /模块 开启。`,
        );
        return;
      }
    }

    // 本地快捷指令（随机数、算式、电码、天气、对联、签到、统计）不经过问一问。
    const commandStartedAt = Date.now();
    const local = await this.runLocalCommand(
      incoming,
      context,
      numericMetroChoice ? { commandOverride: parsed } : undefined,
    );
    const commandMs = Date.now() - commandStartedAt;
    if (local?.handled) {
      this.logger.info(`指令处理完成：${commandMs}ms${local.card ? '（含卡片）' : ''}。`);
      if (local.replyMode === 'metro-candidates') {
        const segments = splitMetroCandidateReply(
          local.reply,
          this.config.reply.segmentChars,
          maxReplies,
        );
        for (let index = 0; index < segments.length; index += 1) {
          await this.safeReply(target, messageId, index + 1, segments[index]);
        }
        return;
      }
      const reply = clipCommandReply(local.reply);
      const card = local.card ? decorateCommandCard(local.card, context, target) : null;
      // 手机 QQ 不渲染 Markdown 图片。群聊先主动发卡片、再发被动文字：
      // 卡片不带 msg_id，不会 @ 发起者；文字只 @ 一次。
      if (card && target.kind === 'group') {
        const activeSent = await this.sendCommandCard({
          target,
          messageId,
          card,
          seq: 1,
          active: true,
        });
        if (activeSent) {
          await this.safeReply(target, messageId, 1, reply);
          return;
        }
        this.logger.warn('群聊主动卡片发送失败，改用单张被动卡片。');
        // 主动消息不可用时退回“只发一张被动卡片”：卡面已包含结果，
        // 比文字后补图少一次 @，也比只发文字更不容易丢图。
        const passiveSent = await this.sendCommandCard({
          target,
          messageId,
          card,
          seq: 1,
        });
        if (passiveSent) {
          return;
        }
        await this.safeReply(target, messageId, 1, reply);
        return;
      }
      await this.safeReply(target, messageId, 1, reply);
      if (card) {
        await this.sendCommandCard({ target, messageId, card, seq: 2 });
      }
      return;
    }

    await this.enqueueAsk({
      target,
      messageId,
      userId,
      conversationKey,
      maxReplies,
      incoming,
    });
  }

  /** 单条聊天与批量未知段共用限流、队列及 ask scope 检查。 */
  async enqueueAsk({
    target,
    messageId,
    userId,
    conversationKey,
    maxReplies,
    incoming,
    startSeq = 0,
  }) {
    const userLimit = this.userLimiter.take(`user:${userId}`);
    if (!userLimit.allowed) {
      await this.safeReply(
        target,
        messageId,
        startSeq + 1,
        `问得有点快，请 ${userLimit.retryAfterSec} 秒后再试。`,
      );
      return;
    }
    if (target.kind === 'group') {
      const groupLimit = this.groupLimiter.take(`group:${target.openid}`);
      if (!groupLimit.allowed) {
        await this.safeReply(
          target,
          messageId,
          startSeq + 1,
          `本群问一问提问较多，请 ${groupLimit.retryAfterSec} 秒后再试。`,
        );
        return;
      }
    }

    const question = incoming.slice(0, this.config.reply.maxQuestionChars);
    const enqueuedAt = Date.now();
    const accepted = this.queue.submit(conversationKey, () =>
      this.answer({
        target,
        messageId,
        userId,
        conversationKey,
        question,
        maxReplies,
        enqueuedAt,
        startSeq,
      }),
    );
    if (!accepted) {
      await this.safeReply(target, messageId, startSeq + 1, '排队的问题有点多，请稍后再试。');
    }
  }

  /** 本地快捷指令的公共依赖集中在这里，单条指令和一条消息多指令共用同一条执行路径。 */
  async runLocalCommand(text, context, overrides = {}) {
    return this.command({
      text,
      config: this.config,
      logger: this.logger,
      community: this.community,
      context,
      groupTokens: this.groupLinkTokens,
      linkClient: this.linkClient,
      moduleStore: this.moduleStore,
      materialSourceStore: this.materialSourceStore,
      signage: this.signage,
      ...overrides,
    });
  }

  /**
   * 群聊和单聊共用批量入口：按换行或中英文分号拆分。
   * 至少一段带斜杠，或每段都是明确的自然指令时拆分；未知段交给问答。
   */
  splitMultiCommands(data) {
    return splitMultiCommandText(rawQuestionText(data));
  }

  /**
   * 一条消息多个指令：按顺序执行，每条都重新读取本群策略，结果合并成一条回复。
   * 文字和长图共用同一份有序结果；未知段仍在本地指令完成后单独问答。
   */
  async handleMultiCommands({ segments, target, messageId, context, conversationKey, maxReplies }) {
    if (segments.length > MAX_MULTI_COMMANDS) {
      await this.safeReply(
        target,
        messageId,
        1,
        `一条消息最多处理 ${MAX_MULTI_COMMANDS} 条指令，请拆成几条消息再发。`,
      );
      return;
    }

    const startedAt = Date.now();
    const results = [];
    const fallback = [];
    let hasMetroCandidates = false;
    for (const segment of segments) {
      if (classifyCommand(normalizeQuestion({ content: segment })) === 'reset') {
        this.store.reset(conversationKey);
        results.push({ label: commandLabel('reset'), reply: '上下文已清空，可以开始新问题了。' });
        continue;
      }
      const numericMetroChoice = /^\d+$/u.test(segment.trim()) && hasPendingMetroChoice(context);
      const parsed = numericMetroChoice
        ? { command: 'metroquery', args: segment.trim(), label: segment.trim() }
        : parseIncomingCommand(segment);
      if (!parsed || parsed.unknown) {
        fallback.push(segment);
        continue;
      }
      // 每条指令都重新取一次策略：前一条可能刚用 /模块 改了本群开关。
      const policy = this.policyFor(context);
      const label = commandLabel(parsed.command);
      if (parsed.command === 'help') {
        results.push({ label, reply: buildHelpText(policy, commandHelpText()) });
        continue;
      }
      if (parsed.command === 'modules') {
        const result = handleModuleCommand({
          args: parsed.args,
          context,
          store: this.moduleStore,
          config: this.config,
          limiter: this.toggleLimiter,
        });
        results.push({ label, reply: clipCommandReply(result.reply) });
        continue;
      }
      if (!this.canUseCommand(policy, parsed.command)) {
        results.push({
          label,
          reply: `「${label}」在本群未开启。群主或管理员可以 @我 发送 /模块 开启。`,
        });
        continue;
      }
      const local = await this.runLocalCommand(
        segment,
        context,
        numericMetroChoice ? { commandOverride: parsed } : undefined,
      );
      if (!local?.handled) {
        fallback.push(segment);
        continue;
      }
      const completeCandidates = local.replyMode === 'metro-candidates';
      hasMetroCandidates ||= completeCandidates;
      results.push({
        label,
        reply: completeCandidates
          ? String(local.reply ?? '').trim()
          : clipCommandReply(local.reply),
        card: local.card,
      });
    }

    if (results.length === 0) {
      return { fallback, sent: 0 };
    }
    // 为兜底至少保留一个被动回复序号，已执行结果不能挤掉问答。
    const replyBudget = fallback.length ? Math.max(1, maxReplies - 1) : maxReplies;
    const segmentChars = this.config.reply.segmentChars ?? 900;
    const text = results.map((result) => result.reply).join('\n\n');
    let outSegments = hasMetroCandidates
      ? splitMetroCandidateReply(text, segmentChars, replyBudget)
      : splitText(text, segmentChars);
    if (outSegments.length > replyBudget) {
      // 与 composeAnswer 一致：超出被动回复次数时保留前面的段，并在末段说明已截断。
      const note = '（回答较长，已截断）';
      outSegments = outSegments.slice(0, Math.max(1, replyBudget));
      const lastIndex = outSegments.length - 1;
      const last = outSegments[lastIndex];
      const head =
        last.length + note.length <= segmentChars
          ? last
          : last.slice(0, Math.max(1, segmentChars - note.length));
      outSegments[lastIndex] = `${head}${note}`;
    }

    // 纯文字批次不额外发图；只有一个本地结果（其余为问答）时沿用单卡。
    let card = null;
    if (results.some((result) => result.card)) {
      const image = results.length === 1 ? results[0].card : { type: 'batch', items: results };
      card = decorateCommandCard(image, context, target);
    }
    let activeCardSent = false;
    if (card && target.kind === 'group') {
      activeCardSent = await this.sendCommandCard({
        target,
        messageId,
        card,
        seq: 1,
        active: true,
      });
    }
    let sent = 0;
    for (let index = 0; index < outSegments.length; index += 1) {
      try {
        await this.safeReply(target, messageId, index + 1, outSegments[index]);
        sent += 1;
      } catch (error) {
        this.logger.warn('批量指令结果发送失败：', error);
        break;
      }
    }
    if (card && !activeCardSent && sent < replyBudget) {
      const cardSent = await this.sendCommandCard({ target, messageId, card, seq: sent + 1 });
      if (cardSent) sent += 1;
    }
    this.logger.info(
      `批量指令完成：${results.length} 条，合并 ${outSegments.length} 段，发送 ${sent} 段，` +
        `用时 ${Date.now() - startedAt}ms${card ? '（含卡片）' : ''}。`,
    );
    return { fallback, sent };
  }

  async answer({
    target,
    messageId,
    userId,
    conversationKey,
    question,
    maxReplies,
    enqueuedAt,
    startSeq = 0,
  }) {
    const startedAt = Date.now();
    // 排队时间不在 startedAt 里：排在队列里时还没进这个方法，用户感知的等待比日志大。
    const queuedMs = enqueuedAt ? Math.max(0, startedAt - enqueuedAt) : 0;
    const timings = { assistant: 0, condense: 0, send: 0 };
    // 流式首段：模型还在生成时，先把第一个完整句子发出去，缩短感知等待。
    const streamFirst = Boolean(this.config.reply.streamFirst) && maxReplies > 1;
    const streamMinChars = this.config.reply.streamMinChars ?? 100;
    let streamPrefix = '';
    let streamTask = null;
    const maybeStreamFirst = (partial) => {
      if (!streamFirst || streamTask || typeof partial !== 'string' || !partial) {
        return;
      }
      // 先发提示还没发出去时不要抢 msg_seq=1，否则会和提示撞号被平台去重。
      if (this.config.reply.ack && !ackSent) {
        return;
      }
      if (partial.length < streamMinChars) {
        return;
      }
      const cutIndex = sentenceCutIndex(
        partial,
        streamMinChars,
        this.config.reply.chatMaxChars ?? 360,
      );
      if (!cutIndex) {
        return;
      }
      const rawPrefix = partial.slice(0, cutIndex);
      // 表格、代码块必须等完整，切开会让 QQ 里出现半截格式。
      if (rawPrefix.includes('|') || rawPrefix.includes('```')) {
        return;
      }
      const chunk = prepareAnswerText(rawPrefix, []);
      if (!chunk.trim()) {
        return;
      }
      streamPrefix = rawPrefix;
      streamTask = send(chunk)
        .then((ok) => {
          if (!ok) {
            streamPrefix = '';
          }
          return ok;
        })
        .catch((error) => {
          this.logger.warn('首段先发失败，改为整段发送：', error);
          streamPrefix = '';
          return false;
        });
    };
    // 排队期间管理员也可能改开关，出队时再取本群的有效范围。
    const activePolicy = this.policyFor({ kind: target.kind, groupId: target.openid });
    const capabilities = target.kind === 'group' ? this.askCapabilities(activePolicy) : undefined;
    const lindongOff =
      target.kind === 'group' &&
      LINDONG_SCOPE_IDS.every((id) => activePolicy.modules?.[id] === false);
    let seq = startSeq;
    let ackSent = false;
    let ackTask = null;
    let ackTimer = null;
    const send = async (content) => {
      if (!content) {
        return false;
      }
      seq += 1;
      if (seq > maxReplies) {
        this.logger.warn(`被动回复次数已达上限（${maxReplies}），剩余内容未发送。`);
        return false;
      }
      const sendStartedAt = Date.now();
      try {
        return await this.safeReply(target, messageId, seq, content);
      } finally {
        timings.send += Date.now() - sendStartedAt;
      }
    };
    const startAck = () => {
      if (ackSent) {
        return null;
      }
      // 提示接续批量结果的序号；即使发送失败也不复用。
      ackSent = true;
      seq += 1;
      ackTask = this.sendAck(target, messageId, seq);
      return ackTask;
    };
    const settleAck = async () => {
      if (ackTimer) {
        clearTimeout(ackTimer);
        ackTimer = null;
      }
      if (ackTask) {
        await ackTask;
      }
    };

    if (this.config.reply.ack && maxReplies - seq > 1) {
      if (target.kind === 'group' && this.shouldDeferAck(activePolicy)) {
        // 有问一问范围被关闭时延后提示：被拦截的回复是秒回的，
        // 先发「正在查资料」再没有下文会让成员以为机器人坏了。
        const delayMs = Math.max(0, this.config.reply.ackDelayMs ?? 1000);
        ackTimer = setTimeout(() => {
          ackTimer = null;
          startAck();
        }, delayMs);
        ackTimer.unref?.();
      } else {
        await startAck();
      }
    }

    // 历史中包含旧回答和引用；切换范围后不能把已关闭的资料当作追问上下文。
    const historyScope = lindongOff ? 'without-lindong' : undefined;
    const history = this.store.get(conversationKey, historyScope);
    this.logger.info(
      `回答问题（${target.kind}，${question.length} 字，历史 ${history.length} 条，排队 ${queuedMs}ms）。`,
    );

    const accountContext = lindongOff
      ? undefined
      : await this.resolveAccountContext(
          target,
          userId,
          target.kind === 'group' ? target.openid : undefined,
        );

    let result;
    const assistantStartedAt = Date.now();
    try {
      result = await this.assistant({
        baseUrl: this.config.yct.baseUrl,
        apiKey: this.config.yct.apiKey,
        providerId: this.config.yct.providerId,
        model: this.config.yct.model,
        locale: this.config.yct.locale,
        channel:
          this.config.reply.style === 'chat'
            ? target.kind === 'group'
              ? 'qq-group'
              : 'qq-c2c'
            : undefined,
        capabilities,
        messages: [...history, { role: 'user', content: question }],
        accountContext,
        accountContextSecret: this.config.link?.contextSecret,
        botSecret: this.config.materials?.secret,
        timeoutMs: this.config.reply.answerTimeoutMs,
        logger: this.logger,
        onDelta: (payload) => {
          if (!payload?.reset) {
            maybeStreamFirst(payload?.text ?? '');
          }
        },
      });
    } catch (error) {
      timings.assistant = Date.now() - assistantStartedAt;
      await settleAck();
      this.logger.error(`问一问请求失败（耗时 ${timings.assistant}ms）：`, error);
      await send(friendlyError(error));
      return;
    }

    timings.assistant = Date.now() - assistantStartedAt;
    await settleAck();

    if (!result.error && result.action?.type === 'bind_qq') {
      const bindingMessage = await this.buildAccountBindingMessage(target, userId);
      if (bindingMessage) {
        try {
          const sent = await send(bindingMessage);
          if (sent) {
            this.logger.info('已发送一键绑定链接，等待用户登录临东通完成绑定。');
            return;
          }
        } catch (error) {
          this.logger.warn('一键绑定链接发送失败：', error);
        }
      }
      await send('暂时无法生成一键绑定链接，请发送 /绑定 完成绑定后再问。');
      return;
    }

    const streamStarted = streamTask ? await streamTask : false;
    let prefixSent = Boolean(streamStarted && streamPrefix);
    if (prefixSent && !result.text.startsWith(streamPrefix)) {
      // 极少见：模型重写或 reset 过。已发出的内容收不回来，只能保证剩余内容完整。
      this.logger.warn('首段先发的内容和最终回答对不上，剩余部分按整段处理。');
      prefixSent = false;
    }
    const remainingText = prefixSent ? result.text.slice(streamPrefix.length) : result.text;

    if (result.error) {
      await send(result.error);
      return;
    }

    const scopeModule = this.scopeModuleFromReason(result.reasonCode);
    if (scopeModule) {
      const key = `scope:${target.openid}:${scopeModule}`;
      const hintsEnabled = this.config.modules?.hints !== false;
      const shouldSend = ackSent || (hintsEnabled && this.hints.shouldSend(key));
      if (shouldSend) {
        await send(this.scopeBlockText(scopeModule, activePolicy));
      } else {
        this.logger.debug(`问一问范围「${scopeModule}」未开启，本次提示已节流。`);
      }
      return;
    }

    // 长回答先让模型精炼一次；失败时 composeAnswer 仍会按整句取舍，不会硬截半句。
    // 首段已经发出去时只精炼剩余部分，避免用户先看到的内容又被改写一遍。
    let answerText = remainingText;
    if (this.config.reply.style === 'chat' && this.config.reply.condense) {
      const prepared = prepareAnswerText(remainingText, result.references);
      if (prepared.length > this.config.reply.condenseThreshold) {
        const condenseStartedAt = Date.now();
        try {
          const condensed = await this.condense({
            providerId: this.config.yct.providerId,
            model: this.config.yct.model,
            apiKey: this.config.yct.apiKey,
            text: prepared,
            question,
            targetChars: this.config.reply.condenseChars,
            timeoutMs: Math.min(this.config.reply.answerTimeoutMs, 20_000),
            logger: this.logger,
          });
          if (condensed && condensed.length < prepared.length) {
            answerText = condensed;
            this.logger.info(`回答精炼：${prepared.length} 字 → ${condensed.length} 字。`);
          }
        } catch (error) {
          this.logger.warn('精炼回答失败，改用本地按句取舍：', error);
        }
        timings.condense = Date.now() - condenseStartedAt;
      }
    }

    const imageUrl = pickReferenceImage({
      references: result.references,
      enabled: this.config.reply.images,
      publicBaseUrl: this.config.yct.publicBaseUrl,
      hosts: this.config.reply.imageHosts,
    });

    const segments = composeAnswer({
      text: answerText,
      references: result.references,
      followups: result.followups,
      segmentChars: this.config.reply.segmentChars,
      maxChars: this.config.reply.style === 'chat' ? this.config.reply.chatMaxChars : 0,
      appendSources: this.config.reply.appendSources,
      followupSuggestions: this.config.reply.followups,
      links: this.config.reply.links,
      maxSegments: Math.max(1, maxReplies - seq),
    });
    if (segments.length === 0) {
      if (prefixSent) {
        // 首段已经覆盖了全部内容，不必再发“没有可读内容”。
        this.store.append(conversationKey, 'user', question, historyScope);
        this.store.append(conversationKey, 'assistant', streamPrefix, historyScope);
        this.logger.info(
          `回答完成（首段已含全部内容）：${result.text.length} 字，用时 ${Date.now() - startedAt}ms` +
            `（排队 ${queuedMs}ms，问一问 ${timings.assistant}ms，精炼 ${timings.condense}ms，` +
            `发送 ${timings.send}ms）。`,
        );
        return;
      }
      await send('问一问没有返回可读内容，请换个问法再试。');
      return;
    }

    let sent = 0;
    const answerImage = imageUrl ? await this.uploadAnswerImage(target, imageUrl) : null;
    if (imageUrl && !answerImage) {
      this.logger.warn(`回答配图上传失败，改发纯文字：${imageUrl}`);
    }

    for (const segment of segments) {
      try {
        const ok = await send(segment);
        if (!ok) {
          break;
        }
        sent += 1;
      } catch (error) {
        this.logger.error('发送 QQ 消息失败：', error);
        break;
      }
    }

    if (sent > 0 && answerImage) {
      if (target.kind === 'group') {
        // 手机 QQ 对 Markdown 图片兼容性差；配图改走主动图片，不再 @ 第二次。
        const ok = await this.sendImageFile(target, messageId, 1, answerImage, { active: true });
        if (!ok) {
          this.logger.warn('主动配图发送失败，保留已发送的文字回答。');
        }
      } else if (seq < maxReplies) {
        seq += 1;
        await this.sendImageFile(target, messageId, seq, answerImage);
      }
    }

    if (sent > 0) {
      this.store.append(conversationKey, 'user', question, historyScope);
      this.store.append(
        conversationKey,
        'assistant',
        prefixSent ? `${streamPrefix}${segments.join('\n')}` : segments.join('\n'),
        historyScope,
      );
      this.logger.info(
        `回答完成${prefixSent ? '（首段已先发）' : ''}${answerImage ? '（含配图）' : ''}：` +
          `${result.text.length} 字，发送 ${sent}/${segments.length} 段，` +
          `用时 ${Date.now() - startedAt}ms（排队 ${queuedMs}ms，问一问 ${timings.assistant}ms，` +
          `精炼 ${timings.condense}ms，发送 ${timings.send}ms）。`,
      );
    }
  }

  /**
   * 生成按需绑定链接：链接绑定到当前事件的 open_id。
   * 单聊登录后直接完成；群聊保留发送者回群 /确认，避免公开链接被其他人抢先绑定。
   */
  async buildAccountBindingMessage(target, userId) {
    if (
      !this.linkClient.enabled ||
      (target.kind === 'group' && this.config.link?.groupEnabled === false)
    ) {
      return '';
    }
    try {
      // 单聊链接只发给本人，可以登录即绑定；群聊链接在群里公开，
      // 必须保留发送者回群 /确认 的环节，避免被其他人抢先绑定。
      let url = '';
      if (target.kind === 'group') {
        const created = await this.linkClient.createGroupToken({
          openId: userId,
          groupOpenId: target.openid,
        });
        url = typeof created?.url === 'string' ? created.url : '';
        const token = extractTokenFromUrl(url);
        if (!token) {
          return '';
        }
        // 按需链接也要放进群 token 缓存，用户回群 /确认 时机器人才能找到它。
        const cached = this.groupLinkTokens.set({
          groupOpenId: target.openid,
          memberOpenId: userId,
          token,
          expiresAt: created?.expiresAt,
        });
        if (!cached) {
          return '';
        }
      } else {
        const created = await this.linkClient.createToken(userId, { auto: true });
        url = typeof created?.url === 'string' ? created.url : '';
      }
      if (!url) {
        return '';
      }
      return target.kind === 'group'
        ? `为了按你的账号回答，请点开下面这条链接，用 QQ 登录临东通。登录后网页会显示 6 位确认码，回到本群发送 /确认 加确认码即可完成绑定，不用再发 /绑定。链接 5 分钟内有效：\n${url}`
        : `为了按你的账号回答，请点开下面这条链接，用 QQ 登录临东通后会自动完成绑定。链接 5 分钟内有效：\n${url}`;
    } catch (error) {
      this.logger.warn('生成一键绑定链接失败：', error);
      return '';
    }
  }

  async resolveAccountContext(target, userId, groupOpenId) {
    if (
      !userId ||
      !this.config.link?.contextSecret ||
      !this.linkClient.enabled ||
      (target.kind === 'group' && !groupOpenId)
    ) {
      return undefined;
    }
    const cacheKey = `${target.kind}:${target.openid}:${userId}`;
    const now = Date.now();
    const cached = this.accountContextCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.context;
    }

    let context;
    try {
      const link =
        target.kind === 'group'
          ? await this.linkClient.resolveGroup({ openId: userId, groupOpenId })
          : await this.linkClient.resolve(userId);
      if (link?.ldpassUserId) {
        context = {
          ldpassUserId: link.ldpassUserId,
          openId: userId,
          scope: target.kind === 'group' ? 'group' : 'c2c',
          ...(target.kind === 'group' ? { groupOpenId } : {}),
          ...(link.serverAccountName ? { serverAccountName: link.serverAccountName } : {}),
          ...(typeof link.serverAccountVerified === 'boolean'
            ? { serverAccountVerified: link.serverAccountVerified }
            : {}),
        };
      }
    } catch (error) {
      this.logger.warn('读取临东通 QQ 绑定失败，本次按未绑定回答：', error);
    }

    this.accountContextCache.set(cacheKey, {
      context,
      // 未绑定的负缓存短一些：用户刚点完绑定链接/回群确认后，下一条问题应尽快生效。
      expiresAt: now + (context ? 60_000 : 10_000),
    });
    if (this.accountContextCache.size > 500) {
      this.accountContextCache.delete(this.accountContextCache.keys().next().value);
    }
    return context;
  }

  async uploadAnswerImage(target, url) {
    try {
      if (target.kind === 'group') {
        return await this.api.uploadGroupImage(target.openid, url);
      }
      return await this.api.uploadC2CImage(target.openid, url);
    } catch (error) {
      this.logger.warn('回答配图上传失败：', error);
      return null;
    }
  }

  async sendImageFile(target, messageId, seq, fileInfo, { active = false } = {}) {
    try {
      if (target.kind === 'group') {
        await this.api.sendGroupImage(
          target.openid,
          active ? { fileInfo } : { fileInfo, msgId: messageId, msgSeq: seq },
        );
      } else {
        await this.api.sendC2CImage(target.openid, { fileInfo, msgId: messageId, msgSeq: seq });
      }
      return true;
    } catch (error) {
      this.logger.warn('图片发送失败：', error);
      return false;
    }
  }

  async sendImageUrl(target, messageId, seq, url, { active = false } = {}) {
    try {
      if (target.kind === 'group') {
        const fileInfo = await this.api.uploadGroupImage(target.openid, url);
        await this.api.sendGroupImage(
          target.openid,
          active ? { fileInfo } : { fileInfo, msgId: messageId, msgSeq: seq },
        );
      } else {
        const fileInfo = await this.api.uploadC2CImage(target.openid, url);
        await this.api.sendC2CImage(target.openid, { fileInfo, msgId: messageId, msgSeq: seq });
      }
      this.logger.info(`图片已发送：${url}`);
      return true;
    } catch (error) {
      this.logger.warn(`图片发送失败：${url}`, error);
      return false;
    }
  }

  async sendCommandCard({ target, messageId, card, seq, active = false }) {
    if (!this.config.reply.cards) {
      return false;
    }
    if (typeof this.cardRenderer !== 'function') {
      return false;
    }

    try {
      const renderStartedAt = Date.now();
      const png = await this.cardRenderer(card, {
        allowedImageHosts: [this.config.yct.publicBaseUrl, ...this.config.reply.imageHosts].filter(
          Boolean,
        ),
      });
      const renderMs = Date.now() - renderStartedAt;
      if (!png || png.length === 0) {
        this.logger.warn(`指令卡片渲染结果为空：${card.type}`);
        return false;
      }
      const uploadStartedAt = Date.now();
      if (target.kind === 'group') {
        const fileInfo = await this.api.uploadGroupImageData(target.openid, png);
        await this.api.sendGroupImage(
          target.openid,
          active ? { fileInfo } : { fileInfo, msgId: messageId, msgSeq: seq },
        );
      } else {
        const fileInfo = await this.api.uploadC2CImageData(target.openid, png);
        await this.api.sendC2CImage(target.openid, {
          fileInfo,
          msgId: messageId,
          msgSeq: seq,
        });
      }
      this.logger.info(
        `指令卡片已在机器人本地渲染并发送（${active ? '主动' : '被动'}，渲染 ${renderMs}ms，` +
          `上传发送 ${Date.now() - uploadStartedAt}ms）：${card.type}`,
      );
      return true;
    } catch (error) {
      this.logger.warn('指令卡片本地渲染或发送失败：', error);
      return false;
    }
  }

  async sendAck(target, messageId, seq) {
    try {
      if (target.kind === 'group') {
        await this.api.sendGroupMessage(target.openid, {
          msg_type: 0,
          content: '问一问正在查资料，稍等。',
          msg_id: messageId,
          msg_seq: seq,
        });
      } else {
        await this.api.sendC2CTyping(target.openid, { msgId: messageId, msgSeq: seq });
      }
      return true;
    } catch (error) {
      this.logger.warn('发送先发提示失败：', error);
      return false;
    }
  }

  async safeReply(target, messageId, seq, content) {
    if (target.kind === 'group') {
      await this.api.sendGroupMessage(target.openid, {
        msg_type: 0,
        content,
        msg_id: messageId,
        msg_seq: seq,
      });
    } else {
      await this.api.sendC2CMessage(target.openid, {
        msg_type: 0,
        content,
        msg_id: messageId,
        msg_seq: seq,
      });
    }
    return true;
  }
}

/** 平台重投按消息 ID + 消息序号去重。网关 s 是传输序号，不能用于消息去重。 */
function messageDedupeKey(data) {
  if (!data.id) return '';
  const sequence = data.msg_seq;
  return sequence === undefined || sequence === null
    ? data.id
    : JSON.stringify([data.id, sequence]);
}

function userDisplayName(data) {
  return data.author?.member_nickname || data.author?.username || '';
}

function normalizeMemberRole(value) {
  const role = String(value ?? '').toLowerCase();
  return ['owner', 'admin', 'member'].includes(role) ? role : 'unknown';
}

function memberOpenId(data) {
  return (
    data.member_openid ||
    data.author?.member_openid ||
    data.user_openid ||
    data.member?.openid ||
    ''
  );
}

function decorateCommandCard(card, context, target) {
  const sender = context?.userName || (target.kind === 'group' ? '群成员' : '用户');
  const sentAt = shanghaiClock();
  return {
    ...card,
    footer: card.footer
      ? `${card.footer}｜${sender}｜${sentAt}`
      : `雨城通 · 问一问｜${sender}｜${sentAt}`,
  };
}

function shanghaiClock() {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

/**
 * 在流式文本里找一个可以安全断开的句子边界，返回切断位置（不含）。
 * 只在 minChars–maxChars 之间找，避免把一句话切成两半或者第一段就刷屏。
 */
function sentenceCutIndex(text, minChars, maxChars) {
  const limit = Math.min(text.length, Math.max(minChars, maxChars));
  for (let index = limit; index > minChars; index -= 1) {
    if ('。！？；!?;\n'.includes(text[index - 1])) {
      return index;
    }
  }
  return 0;
}

/**
 * 跨城候选不能用普通指令的 800 字摘要。优先沿用配置分段，超预算时增大单段，
 * 仍限制群 5 / 私聊 4 次被动回复；3500 字保守低于 QQ 4k 单条上限。
 */
function splitMetroCandidateReply(value, configuredChars, maxReplies) {
  const text = String(value ?? '').trim();
  const budget = Math.max(1, maxReplies);
  const preferredChars = Math.max(100, Math.min(Number(configuredChars) || 900, 3500));
  let segments = [];
  for (const limit of new Set([preferredChars, Math.max(preferredChars, 1500), 3500])) {
    segments = splitText(text, limit);
    if (segments.length <= budget) return segments;
  }
  // 不能无限增加 msg_seq，也不能静默丢候选、假称完整；只在平台单次容量确实不足时提示。
  const note = '（候选列表超过QQ单次回复容量，未能完整发送；请补充城市缩小范围。）';
  const kept = segments.slice(0, budget);
  const last = kept.length - 1;
  kept[last] = `${kept[last].slice(0, 3500 - note.length)}${note}`;
  return kept;
}

function clipCommandReply(value) {
  const text = String(value ?? '').trim();
  return text.length > 800 ? `${text.slice(0, 799)}…` : text;
}

function normalizeQuestion(data) {
  const raw = typeof data.content === 'string' ? data.content : '';
  const content = raw
    .replace(/<@[!&]?\w+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const reference = formatReferenceContext(data);
  if (content && reference) {
    return `${reference}\n${content}`;
  }
  if (content) {
    return content;
  }
  if (reference) {
    return reference;
  }
  if (Array.isArray(data.attachments) && data.attachments.length > 0) {
    return '';
  }
  return '';
}

function hasMessageReference(data) {
  return Boolean(formatReferenceContext(data));
}

/** 群聊消息是否显式 @ 了机器人：正文带 mention 标记或 mentions 里标记了当前机器人。 */
function hasExplicitAtMention(data) {
  const content = typeof data?.content === 'string' ? data.content : '';
  if (/<@[!&]?\w+>/.test(content)) return true;
  const mentions = Array.isArray(data?.mentions) ? data.mentions : [];
  return mentions.some((item) => item && (item.is_you === true || item.bot === true));
}

/** 群聊里只引用了消息、没有 @ 机器人的消息不应触发回答。 */
function isGroupReplyWithoutAt(data) {
  return hasMessageReference(data) && !hasExplicitAtMention(data);
}

function formatReferenceContext(data) {
  const reference = data?.message_reference ?? data?.reference ?? data?.quote;
  if (!reference || typeof reference !== 'object') {
    return '';
  }
  const message = reference.message ?? reference.data ?? reference;
  const text = message.content ?? message.text ?? message.message?.content ?? message.message?.text;
  if (typeof text !== 'string' || !text.trim()) {
    return '';
  }
  const author =
    message.author?.username ??
    message.author?.nickname ??
    message.sender?.username ??
    reference.author?.username ??
    reference.author?.nickname ??
    '';
  const label = author ? `引用 ${author}` : '引用消息';
  return `[${label}] ${text
    .replace(/<@[!&]?\w+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()}`;
}

/**
 * 识别“一条消息多条指令”用的原始文本：去掉 @ 标记和零宽字符，但保留换行和分号。
 * 普通问答仍然走 normalizeQuestion 把空白收成一行。
 */
function rawQuestionText(data) {
  const raw = typeof data.content === 'string' ? data.content : '';
  return raw
    .replace(/<@[!&]?\w+>/g, '')
    .replace(/[\u200b-\u200d\ufeff\u2060]/gu, '')
    .replace(/\r\n?/g, '\n')
    .trim();
}

function isOpsStatusCommand(text) {
  const normalized = String(text ?? '')
    .trim()
    .replace(/^\/+/u, '')
    .replace(/\s+/gu, '');
  return ['运维', '运维提醒', 'ops'].includes(normalized);
}

function friendlyError(error) {
  if (error?.name === 'AssistantError') {
    // 网络错误里带着内部地址，只写日志，不要把 http://127.0.0.1 发到群里。
    if (error.code === 'network') {
      return '连不上问一问服务，请稍后再试。';
    }
    return typeof error.message === 'string'
      ? error.message.slice(0, 400)
      : '问一问暂时不可用，请稍后再试。';
  }
  if (typeof error?.message === 'string' && error.message.includes('QQ 接口')) {
    return '回答发送没有成功，可能是机器人权限或回复窗口已过期，请稍后再试。';
  }
  return '问一问暂时不可用，请稍后再试。';
}
