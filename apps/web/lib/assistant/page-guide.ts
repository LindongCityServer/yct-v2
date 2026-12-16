import type { LocaleCode } from '@yct/contracts';

interface PageGuide {
  title: string;
  summary: string;
}

type GuideTable = Record<string, PageGuide>;

const zhCnGuides: GuideTable = {
  '/map': {
    title: '地图',
    summary:
      '地图页用于查看地点、线路、站点和周边。可以直接在地图内搜索地点或线路，点击标记查看详情，规划路线、收藏地点或分享当前位置。',
  },
  '/map/navigate': {
    title: '路线导航',
    summary:
      '路线导航页用于按规划路线逐步指引，支持模拟导航和实时导航：准备页有“模拟导航”和“实时导航”两个开始按钮；模拟导航按估算速度演示整段行程，不跟随玩家位置；实时导航在登录并验证服务器账号后跟随本人实时位置更新进度，步行和打车方案都可用。运行中可查看完整步骤和当前路名、暂停/继续、手动重新规划；实时模式默认开启偏航自动重新规划（可在“更多”里关闭），语音播报支持简洁/标准/详细/关闭。开启“在所有页面显示搜索与问一问入口”后，导航页会出现问一问入口：长按约 0.6 秒说话、松开提交，顶部浮层只显示一句约 60–80 字的简短回答，不展开全文、不显示引用或卡片，也不保留历史；问一问只读，不执行改目的地、手动重新规划或开关播报等动作。',
  },
  '/travel/schedules': {
    title: '班次查询',
    summary:
      '班次查询页用于按出发地、目的地和时间筛选船班、车次等班次，可以查看出发到达时间、票价和运营方。',
  },
  '/travel/ticketing': {
    title: '购票',
    summary: '购票页用于选择班次、填写乘客信息并生成订单，已登录后可以查看订单和乘车凭证。',
  },
  '/travel': {
    title: '出行',
    summary: '出行页汇总班次查询、购票和行程提醒等出行相关入口。',
  },
  '/services/faq': {
    title: '帮助与常见问题',
    summary: '帮助页按主题整理了使用说明和常见问题，可以直接在页面内查找关键词。',
  },
  '/services/transit-materials': {
    title: '公共交通导视',
    summary:
      '用于生成公交站牌和地铁导视物料（线路图、站名、方向），可选择服务器线网、示例项目、导入项目或手动输入，编辑后预览、提交审核并下载。',
  },
  '/services/road-materials': {
    title: '路牌物料',
    summary:
      '用于生成路牌和地址牌，按道路坐标或地图地点设置安装位置、朝向和尺寸，预览后提交审核或下载。',
  },
  '/services': {
    title: '服务',
    summary: '服务页提供导视物料、路牌、RMP 导入等站内工具入口。',
  },
  '/account': {
    title: '账号设置',
    summary:
      '账号设置页用于登录账号、调整外观与材质、管理离线包和通知，以及配置搜索与问一问的模型 Key。',
  },
  '/operations': {
    title: '运营信息',
    summary: '运营信息页发布公告、停运调整和服务变更，详情页包含发布时间和正文。',
  },
  '/search': {
    title: '搜索',
    summary: '搜索页按运营信息、地点、班次和服务分类展示结果，可以把当前关键词交给问一问继续追问。',
  },
  '/': {
    title: '首页',
    summary: '首页汇总搜索、乘车码、地图、出行和运营信息等常用入口。',
  },
};

const zhHantGuides: GuideTable = {
  '/map': {
    title: '地圖',
    summary:
      '地圖頁用於查看地點、路線、站點和周邊。可以直接在地圖內搜尋地點或路線，點擊標記查看詳情，規劃路線、收藏地點或分享目前位置。',
  },
  '/map/navigate': {
    title: '路線導航',
    summary:
      '路線導航頁用於依規劃路線逐步指引，支援模擬導航和即時導航：準備頁有「模擬導航」和「即時導航」兩個開始按鈕；模擬導航按估算速度演示整段行程，不跟隨玩家位置；即時導航在登入並驗證伺服器帳號後跟隨本人即時位置更新進度，步行和計程車方案都可用。執行中可查看完整步驟和目前路名、暫停/繼續、手動重新規劃；即時模式預設開啟偏航自動重新規劃（可在「更多」裡關閉），語音播報支援簡潔/標準/詳細/關閉。開啟「在所有頁面顯示搜尋與問一問入口」後，導航頁會出現問一問入口：長按約 0.6 秒說話、鬆開提交，頂部浮層只顯示一句約 60–80 字的簡短回答，不展開全文、不顯示引用或卡片，也不保留歷史；問一問只讀，不執行改目的地、手動重新規劃或開關播報等動作。',
  },
  '/travel/schedules': {
    title: '班次查詢',
    summary:
      '班次查詢頁用於依出發地、目的地和時間篩選船班、車次等班次，可以查看出發到達時間、票價和營運方。',
  },
  '/travel/ticketing': {
    title: '購票',
    summary: '購票頁用於選擇班次、填寫乘客資訊並產生訂單，已登入後可以查看訂單和乘車憑證。',
  },
  '/travel': { title: '出行', summary: '出行頁彙整班次查詢、購票和行程提醒等出行相關入口。' },
  '/services/faq': {
    title: '說明與常見問題',
    summary: '說明頁依主題整理了使用說明和常見問題，可以直接在頁面內查找關鍵字。',
  },
  '/services/transit-materials': {
    title: '公共運輸導視',
    summary:
      '用於產生公車站牌和捷運導視物料（路線圖、站名、方向），可選擇伺服器路網、範例專案、匯入專案或手動輸入，編輯後預覽、提交審核並下載。',
  },
  '/services/road-materials': {
    title: '路牌物料',
    summary:
      '用於產生路牌和地址牌，依道路座標或地圖地點設定安裝位置、朝向和尺寸，預覽後提交審核或下載。',
  },
  '/services': { title: '服務', summary: '服務頁提供導視物料、路牌、RMP 匯入等站內工具入口。' },
  '/account': {
    title: '帳號設定',
    summary:
      '帳號設定頁用於登入帳號、調整外觀與材質、管理離線包和通知，以及設定搜尋與問一問的模型 Key。',
  },
  '/operations': {
    title: '營運資訊',
    summary: '營運資訊頁發布公告、停運調整和服務變更，詳情頁包含發布時間和正文。',
  },
  '/search': {
    title: '搜尋',
    summary: '搜尋頁依營運資訊、地點、班次和服務分類展示結果，可以把目前關鍵字交給問一問繼續追問。',
  },
  '/': { title: '首頁', summary: '首頁彙整搜尋、乘車碼、地圖、出行和營運資訊等常用入口。' },
};

const enGuides: GuideTable = {
  '/map': {
    title: 'Map',
    summary:
      'The map page shows places, lines, stations and nearby facilities. You can search in the map, open markers, plan routes, save places and share a location.',
  },
  '/map/navigate': {
    title: 'Route navigation',
    summary:
      'The route navigation page gives turn-by-turn guidance along a planned route in two modes. The prepare panel offers two start buttons, “Simulated navigation” and “Live navigation”: simulated navigation plays the trip at estimated speed without following the player, while live navigation follows your own live position after you sign in and verify your server account (walking and taxi routes are supported). While running you can view the full steps and current road, pause/resume and replan manually; live mode turns on automatic replanning when off route by default (it can be turned off under “More”), and voice guidance can be concise, standard, detailed or off. When “Show the search and Ask entry on all pages” is on, an Ask entry appears on the navigation page: press and hold for about 0.6 seconds to speak, release to submit, and a single short sentence appears in the top overlay without expansion, references, cards or history; Ask is read-only and will not change the destination, replan manually or toggle voice guidance.',
  },
  '/travel/schedules': {
    title: 'Schedules',
    summary:
      'The schedules page filters ferry, coach and rail trips by origin, destination and time, including departure, arrival, fare and operator.',
  },
  '/travel/ticketing': {
    title: 'Ticketing',
    summary:
      'The ticketing page selects a trip, collects passenger details and creates an order; signed-in users can review orders and travel passes.',
  },
  '/travel': {
    title: 'Travel',
    summary: 'The travel page groups schedules, ticketing and trip reminders.',
  },
  '/services/faq': {
    title: 'Help and FAQ',
    summary: 'The help page groups usage guides and frequently asked questions by topic.',
  },
  '/services/transit-materials': {
    title: 'Transit wayfinding materials',
    summary:
      'Generates bus stop and metro wayfinding materials (line maps, station names, directions) from server data, sample or imported projects, or manual input, then previews, reviews and downloads them.',
  },
  '/services/road-materials': {
    title: 'Road sign materials',
    summary:
      'Generates road and address signs from road coordinates or map places, including installation position, orientation and size, then previews, reviews and downloads them.',
  },
  '/services': {
    title: 'Services',
    summary: 'The services page links to wayfinding materials, road signs and the RMP importer.',
  },
  '/account': {
    title: 'Account settings',
    summary:
      'Account settings manages sign-in, appearance and material, offline packages, notifications and the model key for search and Ask.',
  },
  '/operations': {
    title: 'Operations',
    summary: 'Operations publishes announcements, service changes and disruptions with timestamps.',
  },
  '/search': {
    title: 'Search',
    summary:
      'Search groups results into operations, places, schedules and services, and can hand the current keyword to Ask.',
  },
  '/': {
    title: 'Home',
    summary: 'Home groups search, ride code, map, travel and operations entries.',
  },
};

const routesBySpecificity = Object.keys(zhCnGuides).sort(
  (left, right) => right.length - left.length,
);

export function buildPageGuide(pathname: string, locale: LocaleCode): PageGuide | undefined {
  const table = locale === 'en' ? enGuides : locale === 'zh-Hant' ? zhHantGuides : zhCnGuides;
  if (!pathname) {
    return undefined;
  }

  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/') {
    return table['/'];
  }

  for (const route of routesBySpecificity) {
    if (route === '/') {
      continue;
    }
    if (normalized === route || normalized.endsWith(route) || normalized.includes(`${route}/`)) {
      return table[route];
    }
  }

  return undefined;
}
