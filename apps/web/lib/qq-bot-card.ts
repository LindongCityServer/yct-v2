import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { resolveFortuneStickerFile } from './qq-bot-fortune-stickers';

/**
 * QQ 机器人指令结果卡片。
 *
 * 版式对齐地图分享卡片 `.map-share-preview`：
 * - 白色面板、1px 细边框、左上角主题色渐变；
 * - 44px 主题色图标块 + 标题/眉题；
 * - 胶囊 meta、正文描述、可选 rank 列表；
 * - 底部品牌字标 + 免责声明。
 *
 * 颜色值从 `packages/design-tokens/src/index.ts` 复制，避免服务端渲染路由把
 * 纯 TS 的 workspace 包打进 bundle；改 token 时这里要同步。
 */
const colors = {
  primary: '#168F78',
  secondary: '#2584E8',
  tertiary: '#F59B22',
  surface: '#F7F8F8',
  surfacePanel: '#FFFFFF',
  surfaceMuted: '#EEF1F1',
  text: '#111817',
  textSecondary: '#364240',
  textMuted: '#7A8684',
  border: '#DFE5E4',
  borderSubtle: '#E9EDEC',
  accentGray: '#6F7775',
  accentRed: '#C93A3A',
} as const;

const brandLight = '#32C5C7';
const brandDeep = '#0E8384';
const fontFamily = "'HarmonyOS Sans SC', 'Microsoft YaHei', sans-serif";

/**
 * 24×24 车头图标（Material Symbols，Apache-2.0）。
 * directions_railway 为单风挡动车组，directions_railway_2 为 CR450 系车头，directions_subway 为两窗两灯的城市/普速车头。
 * 这些图标直接用 24 单位坐标系绘制（不同于下面 960 单位的 Material 图标）。
 */
const liveryIconPaths24: Record<string, string> = {
  directions_railway:
    'M6 21v-1l1.5-1q-1.475 0-2.488-1.012T4 15.5V6q0-2.075 1.925-3.037T12 2q4.3 0 6.15.925T20 6v9.5q0 1.475-1.012 2.488T16.5 19l1.5 1v1zm0-11h12V7H6zm7.063 5.563q.437-.438.437-1.063t-.437-1.062T12 13t-1.062.438T10.5 14.5t.438 1.063T12 16t1.063-.437',
  directions_railway_2:
    'm4 22 2-2h12l2 2zm3-3 1-1h-.5q-1.45 0-2.475-1.025T4 14.5V8q0-3.225 2.313-5.113T12 1t5.688 1.888T20 8v6.5q0 1.45-1.025 2.475T16.5 18H16l1 1zm6.063-4.437q.437-.438.437-1.063t-.437-1.062T12 12t-1.062.438T10.5 13.5t.438 1.063T12 15t1.063-.437M6 9h12V8q0-.575-.112-1.062T17.575 6H6.425q-.2.45-.312.938T6 8z',
  directions_subway:
    'M6 21v-1l1.5-1q-1.475 0-2.488-1.012T4 15.5V6q0-2.075 1.925-3.037T12 2q4.3 0 6.15.925T20 6v9.5q0 1.475-1.012 2.488T16.5 19l1.5 1v1zm0-11h5V7H6zm7 0h5V7h-5zm-3.437 5.563Q10 15.125 10 14.5t-.437-1.062T8.5 13t-1.062.438T7 14.5t.438 1.063T8.5 16t1.063-.437m7 0Q17 15.125 17 14.5t-.437-1.062T15.5 13t-1.062.438T14 14.5t.438 1.063T15.5 16t1.063-.437',
};

/**
 * Material Symbols 官方 SVG path（24px，viewBox 0 -960 960 960）。
 * 从 fonts.gstatic.com 的 short-term release 取回后内嵌，运行时不依赖 Google Fonts。
 */
const materialIconPaths: Record<string, string> = {
  analytics:
    'M280-280h80v-200h-80v200Zm320 0h80v-400h-80v400Zm-160 0h80v-120h-80v120Zm0-200h80v-80h-80v80ZM200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560H200v560Zm0-560v560-560Z',
  auto_awesome:
    'm760-600-50-110-110-50 110-50 50-110 50 110 110 50-110 50-50 110Zm0 560-50-110-110-50 110-50 50-110 50 110 110 50-110 50-50 110ZM360-160 260-380 40-480l220-100 100-220 100 220 220 100-220 100-100 220Zm0-194 40-86 86-40-86-40-40-86-40 86-86 40 86 40 40 86Zm0-126Z',
  calculate:
    'M320-240h60v-80h80v-60h-80v-80h-60v80h-80v60h80v80Zm200-30h200v-60H520v60Zm0-100h200v-60H520v60Zm44-152 56-56 56 56 42-42-56-58 56-56-42-42-56 56-56-56-42 42 56 56-56 58 42 42Zm-314-70h200v-60H250v60Zm-50 472q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560H200v560Zm0-560v560-560Z',
  casino:
    'M342.5-257.5Q360-275 360-300t-17.5-42.5Q325-360 300-360t-42.5 17.5Q240-325 240-300t17.5 42.5Q275-240 300-240t42.5-17.5Zm0-360Q360-635 360-660t-17.5-42.5Q325-720 300-720t-42.5 17.5Q240-685 240-660t17.5 42.5Q275-600 300-600t42.5-17.5Zm180 180Q540-455 540-480t-17.5-42.5Q505-540 480-540t-42.5 17.5Q420-505 420-480t17.5 42.5Q455-420 480-420t42.5-17.5Zm180 180Q720-275 720-300t-17.5-42.5Q685-360 660-360t-42.5 17.5Q600-325 600-300t17.5 42.5Q635-240 660-240t42.5-17.5Zm0-360Q720-635 720-660t-17.5-42.5Q685-720 660-720t-42.5 17.5Q600-685 600-660t17.5 42.5Q635-600 660-600t42.5-17.5ZM200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560H200v560Zm0-560v560-560Z',
  code: 'M320-240 80-480l240-240 57 57-184 184 183 183-56 56Zm320 0-57-57 184-184-183-183 56-56 240 240-240 240Z',
  explore:
    'm300-300 280-80 80-280-280 80-80 280Zm180-120q-25 0-42.5-17.5T420-480q0-25 17.5-42.5T480-540q25 0 42.5 17.5T540-480q0 25-17.5 42.5T480-420Zm0 340q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q133 0 226.5-93.5T800-480q0-133-93.5-226.5T480-800q-133 0-226.5 93.5T160-480q0 133 93.5 226.5T480-160Zm0-320Z',
  location_on:
    'M536.5-503.5Q560-527 560-560t-23.5-56.5Q513-640 480-640t-56.5 23.5Q400-593 400-560t23.5 56.5Q447-480 480-480t56.5-23.5ZM480-186q122-112 181-203.5T720-552q0-109-69.5-178.5T480-800q-101 0-170.5 69.5T240-552q0 71 59 162.5T480-186Zm0 106Q319-217 239.5-334.5T160-552q0-150 96.5-239T480-880q127 0 223.5 89T800-552q0 100-79.5 217.5T480-80Zm0-480Z',
  edit_note:
    'M160-400v-80h280v80H160Zm0-160v-80h440v80H160Zm0-160v-80h440v80H160Zm360 560v-123l221-220q9-9 20-13t22-4q12 0 23 4.5t20 13.5l37 37q8 9 12.5 20t4.5 22q0 11-4 22.5T863-380L643-160H520Zm300-263-37-37 37 37ZM580-220h38l121-122-18-19-19-18-122 121v38Zm141-141-19-18 37 37-18-19Z',
  format_quote:
    'm228-240 92-160q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 23-5.5 42.5T458-480L320-240h-92Zm360 0 92-160q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 23-5.5 42.5T818-480L680-240h-92ZM362.5-517.5Q380-535 380-560t-17.5-42.5Q345-620 320-620t-42.5 17.5Q260-585 260-560t17.5 42.5Q295-500 320-500t42.5-17.5Zm360 0Q740-535 740-560t-17.5-42.5Q705-620 680-620t-42.5 17.5Q620-585 620-560t17.5 42.5Q655-500 680-500t42.5-17.5ZM680-560Zm-360 0Z',
  forum:
    'M880-80 720-240H320q-33 0-56.5-23.5T240-320v-40h440q33 0 56.5-23.5T760-440v-280h40q33 0 56.5 23.5T880-640v560ZM160-473l47-47h393v-280H160v327ZM80-280v-520q0-33 23.5-56.5T160-880h440q33 0 56.5 23.5T680-800v280q0 33-23.5 56.5T600-440H240L80-280Zm80-240v-280 280Z',
  history:
    'M480-120q-138 0-240.5-91.5T122-440h82q14 104 92.5 172T480-200q117 0 198.5-81.5T760-480q0-117-81.5-198.5T480-760q-69 0-129 32t-101 88h110v80H120v-240h80v94q51-64 124.5-99T480-840q75 0 140.5 28.5t114 77q48.5 48.5 77 114T840-480q0 75-28.5 140.5t-77 114q-48.5 48.5-114 77T480-120Zm112-192L440-464v-216h80v184l128 128-56 56Z',
  leaderboard:
    'M160-200h160v-320H160v320Zm240 0h160v-560H400v560Zm240 0h160v-240H640v240ZM80-120v-480h240v-240h320v320h240v400H80Z',
  partly_cloudy_day:
    'M440-760v-160h80v160h-80Zm266 110-56-56 113-114 56 57-113 113Zm54 210v-80h160v80H760Zm3 299L650-254l56-56 114 112-57 57ZM254-650 141-763l57-57 112 114-56 56Zm-14 450h180q25 0 42.5-17.5T480-260q0-25-17-42.5T421-320h-51l-20-48q-14-33-44-52.5T240-440q-50 0-85 35t-35 85q0 50 35 85t85 35Zm0 80q-83 0-141.5-58.5T40-320q0-83 58.5-141.5T240-520q60 0 109.5 32.5T423-400q58 0 97.5 43T560-254q-2 57-42.5 95.5T420-120H240Zm320-134q-5-20-10-39t-10-39q45-19 72.5-59t27.5-89q0-66-47-113t-113-47q-60 0-105 39t-53 99q-20-5-41-9t-41-9q14-88 82.5-144T480-720q100 0 170 70t70 170q0 77-44 138.5T560-254Zm-79-226Z',
  clear_night:
    'M484-80q-84 0-157.5-32t-128-86.5Q144-253 112-326.5T80-484q0-146 93-257.5T410-880q-18 99 11 193.5T521-521q71 71 165.5 100T880-410q-26 144-138 237T484-80Zm0-80q88 0 163-44t118-121q-86-8-163-43.5T464-465q-61-61-97-138t-43-163q-77 43-120.5 118.5T160-484q0 135 94.5 229.5T484-160Zm-20-305Z',
  partly_cloudy_night:
    'M504-465Zm20 385H420l20-12.5q20-12.5 43.5-28t43.5-28l20-12.5q81-6 149.5-49T805-325q-86-8-163-43.5T504-465q-61-61-97-138t-43-163q-77 43-120.5 118.5T200-484v12l-12 5.5q-12 5.5-26.5 11.5T135-443.5l-12 5.5q-2-11-2.5-23t-.5-23q0-146 93-257.5T450-880q-18 99 11 193.5T561-521q71 71 165.5 100T920-410q-26 144-138 237T524-80Zm-284-80h180q25 0 42.5-17.5T480-220q0-25-17-42.5T422-280h-52l-20-48q-14-33-44-52.5T240-400q-50 0-85 34.5T120-280q0 50 35 85t85 35Zm0 80q-83 0-141.5-58.5T40-280q0-83 58.5-141.5T240-480q60 0 109.5 32.5T423-360q57 2 97 42.5t40 97.5q0 58-41 99t-99 41H240Z',
  public:
    'M324-111.5Q251-143 197-197t-85.5-127Q80-397 80-480t31.5-156Q143-709 197-763t127-85.5Q397-880 480-880t156 31.5Q709-817 763-763t85.5 127Q880-563 880-480t-31.5 156Q817-251 763-197t-127 85.5Q563-80 480-80t-156-31.5ZM440-162v-78q-33 0-56.5-23.5T360-320v-40L168-552q-3 18-5.5 36t-2.5 36q0 121 79.5 212T440-162Zm276-102q41-45 62.5-100.5T800-480q0-98-54.5-179T600-776v16q0 33-23.5 56.5T520-680h-80v80q0 17-11.5 28.5T400-560h-80v80h240q17 0 28.5 11.5T600-440v120h40q26 0 47 15.5t29 40.5Z',
  restart_alt:
    'M440-122q-121-15-200.5-105.5T160-440q0-66 26-126.5T260-672l57 57q-38 34-57.5 79T240-440q0 88 56 155.5T440-202v80Zm80 0v-80q87-16 143.5-83T720-440q0-100-70-170t-170-70h-3l44 44-56 56-140-140 140-140 56 56-44 44h3q134 0 227 93t93 227q0 121-79.5 211.5T520-122Z',
  translate:
    'm476-80 182-480h84L924-80h-84l-43-122H603L560-80h-84ZM160-200l-56-56 202-202q-35-35-63.5-80T190-640h84q20 39 40 68t48 58q33-33 68.5-92.5T484-720H40v-80h280v-80h80v80h280v80H564q-21 72-63 148t-83 116l96 98-30 82-122-125-202 201Zm468-72h144l-72-204-72 204Z',
  login: 'M160-440v-80h320l-90-90 56-56 186 186-186 186-56-56 90-90H160Z M640-760h120v640H640Z',
  logout: 'M360-440v-80h280l-90-90 56-56 186 186-186 186-56-56 90-90H360Z M200-760h120v640H200Z',
  train:
    'M160-340v-380q0-53 27.5-84.5t72.5-48q45-16.5 102.5-22T480-880q66 0 124.5 5.5t102 22q43.5 16.5 68.5 48t25 84.5v380q0 59-40.5 99.5T660-200l60 60v20h-80l-80-80H400l-80 80h-80v-20l60-60q-59 0-99.5-40.5T160-340Zm80-220h200v-120H240v120Zm280 0h200v-120H520v120ZM340-320q26 0 43-17t17-43q0-26-17-43t-43-17q-26 0-43 17t-17 43q0 26 17 43t43 17Zm280 0q26 0 43-17t17-43q0-26-17-43t-43-17q-26 0-43 17t-17 43q0 26 17 43t43 17Z',
  assignment:
    'M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h168q13-36 43.5-58t68.5-22q38 0 68.5 22t43.5 58h168q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Zm0-80h560v-560H200v560Zm80-80h280v-80H280v80Zm0-160h400v-80H280v80Zm0-160h400v-80H280v80Zm221.5-198.5Q510-807 510-820t-8.5-21.5Q493-850 480-850t-21.5 8.5Q450-833 450-820t8.5 21.5Q467-790 480-790t21.5-8.5ZM200-200v-560 560Z',
  sunny:
    'M440-760v-160h80v160h-80Zm266 110-55-55 112-115 56 57-113 113Zm54 210v-80h160v80H760ZM440-40v-160h80v160h-80ZM254-652 140-763l57-56 113 113-56 54Zm508 512L651-255l54-54 114 110-57 59ZM40-440v-80h160v80H40Zm157 300-56-57 112-112 29 27 29 28-114 114Zm113-170q-70-70-70-170t70-170q70-70 170-70t170 70q70 70 70 170t-70 170q-70 70-170 70t-170-70Zm283-57q47-47 47-113t-47-113q-47-47-113-47t-113 47q-47 47-47 113t47 113q47 47 113 47t113-47ZM480-480Z',
  cloud:
    'M260-160q-91 0-155.5-63T40-377q0-78 47-139t123-78q25-92 100-149t170-57q117 0 198.5 81.5T760-520q69 8 114.5 59.5T920-340q0 75-52.5 127.5T740-160H260Zm0-80h480q42 0 71-29t29-71q0-42-29-71t-71-29h-60v-80q0-83-58.5-141.5T480-720q-83 0-141.5 58.5T280-520h-20q-58 0-99 41t-41 99q0 58 41 99t99 41Zm220-240Z',
  rainy:
    'M558-84q-15 8-30.5 2.5T504-102l-60-120q-8-15-2.5-30.5T462-276q15-8 30.5-2.5T516-258l60 120q8 15 2.5 30.5T558-84Zm240 0q-15 8-30.5 2.5T744-102l-60-120q-8-15-2.5-30.5T702-276q15-8 30.5-2.5T756-258l60 120q8 15 2.5 30.5T798-84Zm-480 0q-15 8-30.5 2.5T264-102l-60-120q-8-15-2.5-30.5T222-276q15-8 30.5-2.5T276-258l60 120q8 15 2.5 30.5T318-84Zm-18-236q-91 0-155.5-64.5T80-540q0-83 55-145t136-73q32-57 87.5-89.5T480-880q90 0 156.5 57.5T717-679q69 6 116 57t47 122q0 75-52.5 127.5T700-320H300Zm0-80h400q42 0 71-29t29-71q0-42-29-71t-71-29h-60v-40q0-66-47-113t-113-47q-48 0-87.5 26T333-704l-10 24h-25q-57 2-97.5 42.5T160-540q0 58 41 99t99 41Zm180-200Z',
  weather_snowy:
    'M224.5-214.5Q210-229 210-250t14.5-35.5Q239-300 260-300t35.5 14.5Q310-271 310-250t-14.5 35.5Q281-200 260-200t-35.5-14.5Zm120 120Q330-109 330-130t14.5-35.5Q359-180 380-180t35.5 14.5Q430-151 430-130t-14.5 35.5Q401-80 380-80t-35.5-14.5Zm120-120Q450-229 450-250t14.5-35.5Q479-300 500-300t35.5 14.5Q550-271 550-250t-14.5 35.5Q521-200 500-200t-35.5-14.5Zm240 0Q690-229 690-250t14.5-35.5Q719-300 740-300t35.5 14.5Q790-271 790-250t-14.5 35.5Q761-200 740-200t-35.5-14.5Zm-120 120Q570-109 570-130t14.5-35.5Q599-180 620-180t35.5 14.5Q670-151 670-130t-14.5 35.5Q641-80 620-80t-35.5-14.5ZM300-360q-91 0-155.5-64.5T80-580q0-83 55-145t136-73q32-57 87.5-89.5T480-920q90 0 156.5 57.5T717-719q69 6 116 57t47 122q0 75-52.5 127.5T700-360H300Zm0-80h400q42 0 71-29t29-71q0-42-29-71t-71-29h-60v-40q0-66-47-113t-113-47q-48 0-87.5 26T333-744l-10 24h-25q-57 2-97.5 42.5T160-580q0 58 41 99t99 41Zm180-100Z',
  foggy:
    'M720-200q-17 0-28.5-11.5T680-240q0-17 11.5-28.5T720-280q17 0 28.5 11.5T760-240q0 17-11.5 28.5T720-200ZM280-80q-17 0-28.5-11.5T240-120q0-17 11.5-28.5T280-160q17 0 28.5 11.5T320-120q0 17-11.5 28.5T280-80Zm-40-120q-17 0-28.5-11.5T200-240q0-17 11.5-28.5T240-280h360q17 0 28.5 11.5T640-240q0 17-11.5 28.5T600-200H240ZM400-80q-17 0-28.5-11.5T360-120q0-17 11.5-28.5T400-160h280q17 0 28.5 11.5T720-120q0 17-11.5 28.5T680-80H400ZM300-320q-91 0-155.5-64.5T80-540q0-83 55-145t136-73q32-57 87.5-89.5T480-880q90 0 156.5 57.5T717-679q69 6 116 57t47 122q0 75-52.5 127.5T700-320H300Zm0-80h400q42 0 71-29t29-71q0-42-29-71t-71-29h-60v-40q0-66-47-113t-113-47q-48 0-87.5 26T333-704l-10 24h-25q-57 2-97.5 42.5T160-540q0 58 41 99t99 41Zm180-200Z',
  thunderstorm:
    'm300-40 36-100h-76l50-140h100l-43 100h83L340-40h-40Zm270-40 28-80h-78l43-120h100l-35 80h82L610-80h-40ZM300-320q-91 0-155.5-64.5T80-540q0-83 55-145t136-73q32-57 87.5-89.5T480-880q90 0 156.5 57.5T717-679q69 6 116 57t47 122q0 75-52.5 127.5T700-320H300Zm0-80h400q42 0 71-29t29-71q0-42-29-71t-71-29h-60v-40q0-66-47-113t-113-47q-48 0-87.5 26T333-704l-10 24h-25q-57 2-97.5 42.5T160-540q0 58 41 99t99 41Zm180-200Z',
  air: 'M460-160q-50 0-85-35t-35-85h80q0 17 11.5 28.5T460-240q17 0 28.5-11.5T500-280q0-17-11.5-28.5T460-320H80v-80h380q50 0 85 35t35 85q0 50-35 85t-85 35ZM80-560v-80h540q26 0 43-17t17-43q0-26-17-43t-43-17q-26 0-43 17t-17 43h-80q0-59 40.5-99.5T620-840q59 0 99.5 40.5T760-700q0 59-40.5 99.5T620-560H80Zm660 320v-80q26 0 43-17t17-43q0-26-17-43t-43-17H80v-80h660q59 0 99.5 40.5T880-380q0 59-40.5 99.5T740-240Z',
  warning:
    'm40-120 440-760 440 760H40Zm138-80h604L480-720 178-200Zm330.5-51.5Q520-263 520-280t-11.5-28.5Q497-320 480-320t-28.5 11.5Q440-297 440-280t11.5 28.5Q463-240 480-240t28.5-11.5ZM440-360h80v-200h-80v200Zm40-100Z',
  thermostat:
    'M520-520v-80h200v80H520Zm0-160v-80h320v80H520ZM178.5-178.5Q120-237 120-320q0-48 21-89.5t59-70.5v-240q0-50 35-85t85-35q50 0 85 35t35 85v240q38 29 59 70.5t21 89.5q0 83-58.5 141.5T320-120q-83 0-141.5-58.5ZM200-320h240q0-29-12.5-54T392-416l-32-24v-280q0-17-11.5-28.5T320-760q-17 0-28.5 11.5T280-720v280l-32 24q-23 17-35.5 42T200-320Z',
  waves:
    'M80-146v-78q29 0 49.5-9t41.5-19.5q21-10.5 46.5-19t63-8.5q37.5 0 62 8.5t45.5 19q21 10.5 42 19.5t50 9q29 0 50-9t42-19.5q21-10.5 46-19t62.5-8.5q37.5 0 62.5 8.5t46 19q21 10.5 42 19.5t49 9v78q-38 0-63.5-9T770-174.5q-21-10.5-41-19t-49-8.5q-28 0-48.5 8.5t-41 19Q570-164 544.5-155t-64.5 9q-39 0-64.5-9t-46-19.5Q349-185 329-193.5t-48.5-8.5q-28.5 0-49 8.5t-41.5 19Q169-164 143.5-155T80-146Zm0-178v-78q29 0 49.5-9t41.5-19.5q21-10.5 46.5-19t63-8.5q37.5 0 62 8.5t45.5 19q21 10.5 42 19.5t50 9q29 0 50-9t42-19.5q21-10.5 46-19t62-8.5q38 0 63 8.5t46 19q21 10.5 42 19.5t49 9v78q-38 0-63.5-9T770-352.5q-21-10.5-41-19t-49-8.5q-29 0-49.5 8.5t-41 19Q569-342 544-333t-64 9q-39 0-64.5-9t-46-19.5Q349-363 329-371.5t-48.5-8.5q-28.5 0-49 8.5t-41.5 19Q169-342 143.5-333T80-324Zm0-178v-78q29 0 49.5-9t41.5-19.5q21-10.5 46.5-19t63-8.5q37.5 0 62 8.5t45.5 19q21 10.5 42 19.5t50 9q29 0 50-9t42-19.5q21-10.5 46-19t62-8.5q38 0 63 8.5t46 19q21 10.5 42 19.5t49 9v78q-38 0-63.5-9T770-530.5q-21-10.5-41-19t-49-8.5q-28 0-48.5 8.5t-41 19Q570-520 544.5-511t-64.5 9q-39 0-64.5-9t-46-19.5Q349-541 329-549.5t-48.5-8.5q-28.5 0-49 8.5t-41.5 19Q169-520 143.5-511T80-502Zm0-178v-78q29 0 49.5-9t41.5-19.5q21-10.5 46.5-19t63-8.5q37.5 0 62 8.5t45.5 19q21 10.5 42 19.5t50 9q29 0 50-9t42-19.5q21-10.5 46-19t62-8.5q38 0 63 8.5t46 19q21 10.5 42 19.5t49 9v78q-38 0-63.5-9T770-708.5q-21-10.5-41-19t-49-8.5q-28 0-48.5 8.5t-41 19Q570-698 544.5-689t-64.5 9q-39 0-64.5-9t-46-19.5Q349-719 329-727.5t-48.5-8.5q-28.5 0-49 8.5t-41.5 19Q169-698 143.5-689T80-680Z',
  water:
    'M80-240v-80q38 0 56.5-20t77.5-20q59 0 77.5 20t54.5 20q38 0 56.5-20t77.5-20q57 0 77.5 20t56.5 20q38 0 55.5-20t76.5-20q59 0 77.5 20t56.5 20v80q-57 0-77.5-20T746-280q-36 0-54.5 20T614-240q-57 0-77.5-20T480-280q-38 0-56.5 20T346-240q-59 0-76.5-20T214-280q-38 0-56.5 20T80-240Zm0-160v-80q38 0 56.5-20t77.5-20q57 0 76.5 20t55.5 20q38 0 56.5-20t77.5-20q57 0 77 20t55 20q38 0 56.5-20t77.5-20q57 0 77.5 20t56.5 20v80q-59 0-78.5-20T746-440q-36 0-54.5 20T614-400q-57 0-77.5-20T480-440q-38 0-55.5 20T348-400q-59 0-78.5-20T214-440q-36 0-56.5 20T80-400Zm0-160v-80q38 0 56.5-20t77.5-20q57 0 76.5 20t55.5 20q38 0 56.5-20t77.5-20q57 0 77 20t55 20q38 0 56.5-20t77.5-20q57 0 77.5 20t56.5 20v80q-59 0-78.5-20T746-600q-36 0-54.5 20T614-560q-57 0-77.5-20T480-600q-38 0-55.5 20T348-560q-59 0-78.5-20T214-600q-36 0-56.5 20T80-560Z',
  local_fire_department:
    'M240-400q0 52 21 98.5t60 81.5q-1-5-1-9v-9q0-32 12-60t35-51l113-111 113 111q23 23 35 51t12 60v9q0 4-1 9 39-35 60-81.5t21-98.5q0-50-18.5-94.5T648-574q-20 13-42 19.5t-45 6.5q-62 0-107.5-41T401-690q-39 33-69 68.5t-50.5 72Q261-513 250.5-475T240-400Zm240 52-57 56q-11 11-17 25t-6 29q0 32 23.5 55t56.5 23q33 0 56.5-23t23.5-55q0-16-6-29.5T537-292l-57-56Zm0-492v132q0 34 23.5 57t57.5 23q18 0 33.5-7.5T622-658l18-22q74 42 117 117t43 163q0 134-93 227T480-80q-134 0-227-93t-93-227q0-129 86.5-245T480-840Z',
  severe_cold:
    'M800-560q-17 0-28.5-11.5T760-600q0-17 11.5-28.5T800-640q17 0 28.5 11.5T840-600q0 17-11.5 28.5T800-560ZM400-80v-144L296-120l-56-56 160-160v-64h-64L176-240l-56-56 104-104H80v-80h144L120-584l56-56 160 160h64v-64L240-704l56-56 104 104v-144h80v144l104-104 56 56-160 160v64h320v80H656l104 104-56 56-160-160h-64v64l160 160-56 56-104-104v144h-80Zm360-600v-200h80v200h-80Z',
};

export interface SigninCard {
  type: 'signin';
  name: string;
  total: number;
  streak: number;
  already: boolean;
  date: string;
  footer?: string;
}

export interface SigninBoardCard {
  type: 'signin-board';
  rows: Array<{ name: string; total: number; streak: number }>;
  date: string;
  footer?: string;
}

export interface StatsCard {
  type: 'stats';
  days: number;
  total: number;
  uniqueUsers: number;
  activeDays: number;
  fullMessages: boolean;
  date: string;
  footer?: string;
}

export interface MessageBoardCard {
  type: 'board';
  days: number;
  rows: Array<{ name: string; count: number }>;
  fullMessages: boolean;
  date: string;
  footer?: string;
}

export interface FortuneCard {
  type: 'fortune';
  name: string;
  score: number;
  text: string;
  date: string;
  reset: boolean;
  footer?: string;
}

/** 标题图标块：车身底色 + 底部涂装色带 + 车头图标，车次 / 车组卡共用。 */
export interface LiveryIconTile {
  tile: string;
  band: string;
  glyph: string;
  icon: string;
}

export interface ActionCard {
  type: 'action';
  icon: string;
  title: string;
  eyebrow?: string;
  color?: string;
  /** 有值时标题图标用涂装色块渲染，替代默认的纯色 Material 图标。 */
  iconTile?: LiveryIconTile;
  meta?: string[];
  description?: string[];
  rows?: Array<{ label: string; detail?: string; value: string }>;
  footer?: string;
}

export interface ResultCard {
  type: 'result';
  icon: string;
  title: string;
  eyebrow: string;
  color?: string;
  result: string;
  resultLabel?: string;
  note?: string;
  footer?: string;
}

/** 车次时刻卡：按车型主题色渲染，右侧显示时刻，早晚点用颜色标记。 */

export interface StationCard {
  type: 'station';
  name: string;
  eyebrow?: string;
  /** 主题色；缺省用雨城通绿。 */
  color?: string;
  telecode?: string;
  pinyin?: string;
  shortPinyin?: string;
  bureau?: string;
  city?: string;
  cityCode?: string;
  tmis?: string;
  sameCityName?: string;
  sameCityCount?: number;
  /** 车站外观图（机器人侧预取后以 data URI 注入，resvg 不访问外网）。 */
  imageDataUri?: string;
  /** 一两句车站简介。 */
  intro?: string;
  /** 图/文署名，例如「图 N509FZ · 文 求闻百科 · CC BY-SA 4.0」。 */
  mediaCredit?: string;
  /** 求闻百科选段 / 图片的最后更新时间，例如「百科选段更新 2026-05-30 · 图片更新 2026-05-30」。 */
  mediaUpdated?: string;
  /** 求闻百科页面地址（文字回复里做署名链接）。 */
  mediaSourceUrl?: string;
  footer?: string;
}

export interface BoardCard {
  type: 'station-board';
  station: string;
  direction: 'departure' | 'arrival' | 'all';
  dateLabel: string;
  clock: string;
  page: number;
  totalPages: number;
  total: number;
  eyebrow?: string;
  footer?: string;
  entries: Array<{
    time: string;
    code: string;
    startStation?: string;
    endStation?: string;
    destination?: string;
    stops?: string;
    status?: string;
    statusTone?: 'ontime' | 'late' | 'early' | 'unknown';
    carType?: string;
    kind?: 'departure' | 'arrival';
  }>;
}

export interface NoticeCard {
  type: 'notice';
  icon?: string;
  title: string;
  eyebrow?: string;
  color?: string;
  /** 车站外观图（机器人侧预取后注入 data URI）。 */
  imageDataUri?: string;
  imageCredit?: string;
  meta?: string[];
  description?: string[];
  /** 经停站预览：label 站名、detail 备注（上车站/终到/停 N 分）、time 到开时刻。 */
  stops?: Array<{ label: string; detail?: string; time?: string }>;
  stopsTitle?: string;
  stopsNote?: string;
  footer?: string;
}

/** 同城车站列表：城市封面 + 站名/电报码 chip 网格，一次放下全部同城站。 */
export interface StationListCard {
  type: 'station-list';
  city: string;
  title: string;
  eyebrow?: string;
  color?: string;
  count: number;
  /** 城市封面图（机器人侧预取后注入 data URI）。 */
  imageDataUri?: string;
  imageCredit?: string;
  imageSourceUrl?: string;
  stations: Array<{ name: string; code?: string }>;
  footer?: string;
}

/** 地铁首末班方向（车站卡与线路卡共用；夏/冬季、工作日/休息日字段都可选）。 */
export interface MetroTimetableDirection {
  lineName?: string;
  direction?: 'up' | 'down';
  destination: string;
  first?: string;
  last?: string;
  firstWorkday?: string;
  firstRestday?: string;
  firstSummer?: string;
  firstWinter?: string;
  lastWorkday?: string;
  lastRestday?: string;
  lastSummer?: string;
  lastWinter?: string;
  serviceLabel?: string;
}

/** 地铁车站卡：参照铁路车站档案卡——线路色图标块 + 档案网格 + 首末班方向表。 */
export interface MetroStationCard {
  type: 'metro-station';
  city: string;
  name: string;
  color?: string;
  /** 已格式化的开通状态，如「已开通」「未开通」。 */
  status?: string;
  lines: Array<{ name: string; color?: string; operator?: string }>;
  /** 可换乘的其他线路名（不含本站所属线路）。 */
  transfer?: string[];
  operators?: string[];
  exits?: { count: number; codes?: string[]; available?: boolean };
  dataSource?: string;
  /** 数据采集/更新时间，如「采集 2026-12-04」。 */
  updatedAt?: string;
  timetableAvailable?: boolean;
  timetableSource?: string;
  timetableNote?: string;
  directions?: MetroTimetableDirection[];
  officialQueryUrl?: string;
  /** 求闻百科随机图（机器人侧预取 data URI，卡片不访问外网）。 */
  imageDataUri?: string;
  imageCredit?: string;
  imageCaption?: string;
  imageSourceUrl?: string;
  footer?: string;
}

/** 地铁线路卡：参照火车班次卡——线路色带 + 首末班摘要 + 纵向站序时间轴。 */
export interface MetroLineCard {
  type: 'metro-line';
  city: string;
  name: string;
  color?: string;
  eyebrow?: string;
  /** 已格式化的开通状态，如「已开通」「部分区段未开通」「未开通」「环线」。 */
  status?: string;
  firstStation?: string;
  lastStation?: string;
  stationCount?: number;
  operator?: string;
  /** transfer 为已知换乘线路名；只知道是换乘站时用 isTransfer 标记。 */
  stations: Array<{ name: string; transfer?: string[]; isTransfer?: boolean; opened?: boolean }>;
  timetableAvailable?: boolean;
  timetableSource?: string;
  timetableNote?: string;
  directions?: MetroTimetableDirection[];
  /** 贯通/共线时相关线路在本线上覆盖的站名（用于双色时间轴）。 */
  coverage?: Array<{
    lineName: string;
    color?: string;
    stations: string[];
    /** 相关线路中不在本线的延伸站（如 3 号线支线在九里之后到开发区），用于贯通区段色带。 */
    extensionStations?: string[];
    /** 接轨站（如九里）。 */
    junction?: string;
    /** 相关线路延伸端点（如开发区）。 */
    terminal?: string;
    /** 延伸段画在站序列表头还是尾部；缺省按接轨站位置估算。 */
    side?: 'head' | 'tail';
    note?: string;
  }>;
  /** 求闻百科随机图（车站页优先，线路页无图时回退沿线车站图）。 */
  imageDataUri?: string;
  imageCredit?: string;
  imageCaption?: string;
  imageSourceUrl?: string;
  /** 直通/共线等紧凑说明（最多 2 条）。 */
  notes?: string[];
  footer?: string;
}

export interface JourneyLeg {
  code: string;
  carType?: string;
  from: string;
  to: string;
  board?: string;
  alight?: string;
}

export interface JourneyCard {
  type: 'journey';
  title: string;
  eyebrow?: string;
  color?: string;
  meta?: string[];
  stats?: Array<{ label: string; value: string; hint?: string }>;
  legs?: JourneyLeg[];
  footer?: string;
}

export interface TrainCard {
  type: 'train';
  title: string;
  eyebrow?: string;
  /** 卡片底色（浅色晕染/名次圆点等）用的主题色；缺省取 band，band 为纯黑时取 tile。 */
  color?: string;
  /** 车型图标块的底色（车身主色）。 */
  tile?: string;
  /** 图标块底部的裙边/色带颜色（涂装腰线）。 */
  band?: string;
  /** 图标本身的颜色。 */
  glyph?: string;
  /** 图标名：directions_railway / directions_railway_2 / directions_subway。 */
  icon?: string;
  /**
   * 可选百科封面（车型条目的主图，data URI）：放在抬头下方、站表上方。
   * 只有车型能可靠对上求闻百科条目时才会带；车组号对不上时不显示。
   */
  imageDataUri?: string;
  /** 封面署名，例如「图 N509FZ（CC BY-SA 4.0）」。 */
  imageCredit?: string;
  /** 封面说明（通常是匹配到的百科条目名）：渲染成「车型示意图：…（非本趟实拍）」，防止误认。 */
  imageCaption?: string;
  /** 封面来源页面（求闻百科车型条目），仅文字回复/排查用，不参与渲染。 */
  imageSourceUrl?: string;
  meta?: string[];
  schedule?: string;
  rows?: Array<{
    label: string;
    detail?: string;
    /** 兼容字段：到时/开时用「/」拼在一起。 */
    time?: string;
    /** 到达时刻；始发站为空。 */
    arrive?: string;
    /** 出发时刻；终到站为空。 */
    depart?: string;
    delay?: string;
    tone?: '' | 'early' | 'late' | 'ontime';
  }>;
  /** 最近若干次担当车底（日期 + 车组号），车次卡底部展示。 */
  recentUnits?: Array<{ date?: string; unit?: string; coupling?: boolean }>;
  /** 底部历史记录区块的标题；缺省为「最近 N 次车底」。 */
  historyTitle?: string;
  startRank?: number;
  footer?: string;
}

export interface WeatherAlert {
  title: string;
  /** 蓝色 / 黄色 / 橙色 / 红色；缺省时用中性色。 */
  level?: string;
  type?: string;
  issuedAt?: string;
}

export interface WeatherSun {
  sunrise?: string;
  sunset?: string;
  /** day / dawn / dusk / night；用于主题色与“夜间”标签。 */
  phase?: string;
  /** 查询时刻的当地分钟数（0-1439），用于在天空色矩阵之间做连续插值。 */
  minutes?: number;
}

export interface WeatherDay {
  label: string;
  low?: string;
  high?: string;
  condition?: string;
}

export interface WeatherCard {
  type: 'weather';
  place: string;
  /** 省+市，例如“辽宁沈阳”“北京”；显示在日期前，区分重名区县。 */
  region?: string;
  date: string;
  current: {
    temp: string;
    condition: string;
    feels?: string;
    humidity?: string;
    wind?: string;
  };
  /** 昨日天气（来自 Open-Meteo 历史日数据），横向多日预报里单独一列。 */
  yesterday?: WeatherDay;
  days: WeatherDay[];
  alerts?: WeatherAlert[];
  sun?: WeatherSun;
  updated?: string;
  footer?: string;
}

export interface TelegraphCard {
  type: 'telegraph';
  date: string;
  entries: Array<{ char: string; code: string }>;
  footer?: string;
}

export interface Gb2312Card {
  type: 'gb2312';
  date: string;
  entries: Array<{ char: string; area: number; position: number }>;
  footer?: string;
}

export interface CoupletCard {
  type: 'couplet';
  upper: string;
  lower: string;
  horizontal?: string;
  date: string;
  footer?: string;
}

export interface PoiCard {
  type: 'poi';
  label: string;
  category?: string;
  /** 分类语义色，缺省用卡片主色。 */
  color?: string;
  description?: string;
  address?: string;
  openingHours?: string;
  coordinates?: [number, number];
  imageUrl?: string;
  /** 卡片路由预取后内嵌的图片，避免 resvg 访问外网。 */
  imageDataUri?: string;
  /** POI 自己的地图图标；机器人侧预取后注入。 */
  iconUrl?: string;
  iconDataUri?: string;
  qrDataUrl?: string;
  shareUrl: string;
  date: string;
  footer?: string;
}

export interface SignageCard {
  type: 'signage';
  title: string;
  eyebrow: string;
  /** 主题色；不合法的值会退回主色。 */
  color?: string;
  /** Material Symbol 名称，未知时退回 forum。 */
  icon?: string;
  headline: string;
  subline?: string;
  meta?: string[];
  /** 牌面 PNG data URI；机器人侧在本地渲染时注入。 */
  imageDataUri?: string;
  imageWidthPx?: number;
  imageHeightPx?: number;
  qrDataUrl?: string;
  shareUrl?: string;
  date: string;
  footer?: string;
}

export interface DiceCard {
  type: 'dice';
  count: number;
  sides: number;
  bonus: number;
  rolls: number[];
  total: number;
  date: string;
  footer?: string;
}

export type QqBotCard =
  | SigninCard
  | SigninBoardCard
  | StatsCard
  | MessageBoardCard
  | FortuneCard
  | ActionCard
  | ResultCard
  | WeatherCard
  | TelegraphCard
  | Gb2312Card
  | CoupletCard
  | PoiCard
  | SignageCard
  | DiceCard
  | TrainCard
  | StationCard
  | StationListCard
  | MetroStationCard
  | MetroLineCard
  | NoticeCard
  | JourneyCard
  | BoardCard;

export function parseQqBotCardPayload(payload: string): QqBotCard | null {
  if (!payload || payload.length > 4096) {
    return null;
  }
  try {
    const json = Buffer.from(payload, 'base64url').toString('utf8');
    return normalizeCard(JSON.parse(json));
  } catch {
    return null;
  }
}

export function normalizeCard(input: unknown): QqBotCard | null {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const card = input as Record<string, unknown>;
  const date = cleanText(card.date, 10);

  switch (card.type) {
    case 'signin':
      return {
        type: 'signin',
        name: cleanText(card.name, 20) || '群成员',
        total: clampInt(card.total, 1, 99_999, 1),
        streak: clampInt(card.streak, 1, 9_999, 1),
        already: card.already === true,
        date,
        footer: cleanText(card.footer, 80),
      };
    case 'signin-board': {
      const rows = normalizeRows(card.rows, (row) => ({
        name: cleanText(row.name, 20) || '群成员',
        total: clampInt(row.total, 0, 99_999, 0),
        streak: clampInt(row.streak, 0, 9_999, 0),
      }));
      return rows ? { type: 'signin-board', rows, date, footer: cleanText(card.footer, 80) } : null;
    }
    case 'stats':
      return {
        type: 'stats',
        days: clampInt(card.days, 1, 90, 1),
        total: clampInt(card.total, 0, 999_999, 0),
        uniqueUsers: clampInt(card.uniqueUsers, 0, 99_999, 0),
        activeDays: clampInt(card.activeDays, 0, 90, 0),
        fullMessages: card.fullMessages === true,
        date,
        footer: cleanText(card.footer, 80),
      };
    case 'board': {
      const rows = normalizeRows(card.rows, (row) => ({
        name: cleanText(row.name, 20) || '群成员',
        count: clampInt(row.count, 0, 999_999, 0),
      }));
      return rows
        ? {
            type: 'board',
            days: clampInt(card.days, 1, 90, 1),
            rows,
            fullMessages: card.fullMessages === true,
            date,
            footer: cleanText(card.footer, 80),
          }
        : null;
    }
    case 'fortune':
      return {
        type: 'fortune',
        name: cleanText(card.name, 20) || '你',
        score: clampInt(card.score, 1, 100, 1),
        text: cleanText(card.text, 120) || '今天适合按自己的节奏来。',
        date,
        reset: card.reset === true,
        footer: cleanText(card.footer, 80),
      };
    case 'action':
      return {
        type: 'action',
        icon: materialIconName(card.icon),
        title: cleanText(card.title, 30) || '本地指令',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        iconTile: normalizeLiveryIconTile(card.iconTile),
        meta: normalizeTextArray(card.meta, 4, 32),
        description: normalizeTextArray(card.description, 40, 180),
        rows: normalizeActionRows(card.rows),
        footer: cleanText(card.footer, 80),
      };
    case 'station': {
      return {
        type: 'station',
        name: cleanText(card.name, 24) || '车站',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        telecode: cleanText(card.telecode, 10),
        pinyin: cleanText(card.pinyin, 32),
        shortPinyin: cleanText(card.shortPinyin, 16),
        bureau: cleanText(card.bureau, 32),
        city: cleanText(card.city, 24),
        cityCode: cleanText(card.cityCode, 10),
        tmis: cleanText(card.tmis, 10),
        sameCityName: cleanText(card.sameCityName, 24),
        sameCityCount: clampInt(card.sameCityCount, 0, 999, 0),
        imageDataUri: normalizeInlineImage(card.imageDataUri),
        intro: cleanText(card.intro, 160),
        mediaCredit: cleanText(card.mediaCredit, 60),
        mediaUpdated: cleanText(card.mediaUpdated, 80),
        mediaSourceUrl: cleanText(card.mediaSourceUrl, 200),
        footer: cleanText(card.footer, 80),
      };
    }
    case 'station-board': {
      const entries =
        normalizeRows(
          card.entries,
          (row) => {
            const rawKind = cleanText(row.kind, 12);
            const kind =
              rawKind === 'departure' || rawKind === 'arrival'
                ? (rawKind as 'departure' | 'arrival')
                : undefined;
            const rawTone = cleanText(row.statusTone, 12);
            const statusTone: 'ontime' | 'late' | 'early' | 'unknown' =
              rawTone === 'ontime' || rawTone === 'late' || rawTone === 'early'
                ? rawTone
                : 'unknown';
            return {
              time: cleanText(row.time, 8),
              code: cleanText(row.code, 12),
              startStation: cleanText(row.startStation, 20),
              endStation: cleanText(row.endStation, 20),
              destination: cleanText(row.destination, 20),
              stops: cleanText(row.stops, 40),
              status: cleanText(row.status, 12),
              statusTone,
              carType: cleanText(row.carType, 20),
              ...(kind ? { kind } : {}),
            };
          },
          10,
        ) ?? [];
      const directionText = cleanText(card.direction, 12);
      const direction =
        directionText === 'arrival' || directionText === 'all'
          ? (directionText as 'arrival' | 'all')
          : 'departure';
      return {
        type: 'station-board',
        station: cleanText(card.station, 20) || '车站',
        direction,
        dateLabel: cleanText(card.dateLabel, 16),
        clock: cleanText(card.clock, 8),
        page: clampInt(card.page, 1, 99, 1),
        totalPages: clampInt(card.totalPages, 1, 99, 1),
        total: clampInt(card.total, 0, 999, 0),
        eyebrow: cleanText(card.eyebrow, 40),
        footer: cleanText(card.footer, 80),
        entries,
      };
    }
    case 'notice': {
      const noticeImage = normalizeInlineImage(card.imageDataUri);
      const stops =
        normalizeRows(
          card.stops,
          (row) => ({
            label: cleanText(row.label, 20) || '车站',
            detail: cleanText(row.detail, 24),
            time: cleanText(row.time, 16),
          }),
          14,
        ) ?? [];
      return {
        type: 'notice',
        icon: cleanText(card.icon, 32) || 'train',
        title: cleanText(card.title, 30) || '提示',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        imageDataUri: noticeImage,
        imageCredit: cleanText(card.imageCredit, 60),
        meta: normalizeTextArray(card.meta, 4, 32),
        description: normalizeTextArray(card.description, 6, 160),
        stops,
        stopsTitle: cleanText(card.stopsTitle, 20),
        stopsNote: cleanText(card.stopsNote, 80),
        footer: cleanText(card.footer, 80),
      };
    }
    case 'station-list': {
      const stations =
        normalizeRows(
          card.stations,
          (row) => ({
            name: cleanText(row.name, 20) || '车站',
            code: cleanText(row.code, 8).toUpperCase(),
          }),
          120,
        ) ?? [];
      return {
        type: 'station-list',
        city: cleanText(card.city, 24) || '城市',
        title: cleanText(card.title, 30) || '同城车站',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        count: clampInt(card.count, 0, 999, stations.length),
        imageDataUri: normalizeInlineImage(card.imageDataUri),
        imageCredit: cleanText(card.imageCredit, 80),
        imageSourceUrl: cleanText(card.imageSourceUrl, 200),
        stations,
        footer: cleanText(card.footer, 80),
      };
    }
    case 'metro-station': {
      const lines =
        normalizeRows(
          card.lines,
          (row) => ({
            name: cleanText(row.name, 20) || '线路',
            color: normalizeColor(row.color),
            operator: cleanText(row.operator, 30),
          }),
          8,
        ) ?? [];
      const exitsRaw = card.exits;
      const exits =
        exitsRaw && typeof exitsRaw === 'object'
          ? {
              count: clampInt((exitsRaw as Record<string, unknown>).count, 0, 999, 0),
              codes: normalizeTextArray((exitsRaw as Record<string, unknown>).codes, 8, 8),
              available: (exitsRaw as Record<string, unknown>).available !== false,
            }
          : undefined;
      const directions = normalizeMetroDirections(card.directions, 6);
      return {
        type: 'metro-station',
        city: cleanText(card.city, 24) || '城市',
        name: cleanText(card.name, 24) || '车站',
        color: normalizeColor(card.color),
        status: cleanText(card.status, 20),
        lines,
        transfer: normalizeTextArray(card.transfer, 6, 20),
        operators: normalizeTextArray(card.operators, 4, 30),
        ...(exits ? { exits } : {}),
        dataSource: cleanText(card.dataSource, 30),
        updatedAt: cleanText(card.updatedAt, 40),
        timetableAvailable: card.timetableAvailable === true,
        timetableSource: cleanText(card.timetableSource, 80),
        timetableNote: cleanText(card.timetableNote, 120),
        directions,
        officialQueryUrl: cleanText(card.officialQueryUrl, 300),
        imageDataUri: normalizeInlineImage(card.imageDataUri),
        imageCredit: cleanText(card.imageCredit, 80),
        imageCaption: cleanText(card.imageCaption, 40),
        imageSourceUrl: normalizeOptionalImageUrl(card.imageSourceUrl) ?? '',
        footer: cleanText(card.footer, 80),
      };
    }
    case 'metro-line': {
      const stations =
        normalizeRows(
          card.stations,
          (row) => ({
            name: cleanText(row.name, 24) || '车站',
            transfer: normalizeTextArray(row.transfer, 3, 16),
            isTransfer: row.isTransfer === true,
            opened: row.opened !== false,
          }),
          60,
        ) ?? [];
      const directions = normalizeMetroDirections(card.directions, 4);
      // 兼容旧字段：terminals → firstStation/lastStation，note → notes[0]。
      const legacyTerminals = Array.isArray(card.terminals) ? card.terminals : [];
      const firstStation =
        cleanText(card.firstStation, 24) ||
        cleanText(legacyTerminals[0], 24) ||
        cleanText(stations[0]?.name, 24);
      const lastStation =
        cleanText(card.lastStation, 24) ||
        cleanText(legacyTerminals[1], 24) ||
        cleanText(stations[stations.length - 1]?.name, 24);
      const notes = normalizeTextArray(card.notes, 2, 90);
      const coverage =
        normalizeRows(
          card.coverage,
          (row) => ({
            lineName: cleanText(row.lineName, 24) || '相关线路',
            color: normalizeColor(row.color),
            stations: normalizeTextArray(row.stations, 60, 24),
            extensionStations: normalizeTextArray(row.extensionStations, 60, 24),
            junction: cleanText(row.junction, 24),
            terminal: cleanText(row.terminal, 24),
            ...(row.side === 'head' || row.side === 'tail'
              ? { side: row.side as 'head' | 'tail' }
              : {}),
            note: cleanText(row.note, 60),
          }),
          3,
        )?.map((entry) => ({
          ...entry,
          ...(entry.extensionStations.length > 0
            ? { extensionStations: entry.extensionStations }
            : { extensionStations: [] }),
        })) ?? [];
      return {
        type: 'metro-line',
        city: cleanText(card.city, 24) || '城市',
        name: cleanText(card.name, 24) || '线路',
        color: normalizeColor(card.color),
        eyebrow: cleanText(card.eyebrow, 40),
        status: cleanText(card.status, 24),
        ...(firstStation ? { firstStation } : {}),
        ...(lastStation ? { lastStation } : {}),
        stationCount: clampInt(card.stationCount, 0, 999, stations.length),
        operator: cleanText(card.operator, 30),
        stations,
        timetableAvailable: card.timetableAvailable === true,
        timetableSource: cleanText(card.timetableSource, 80),
        timetableNote: cleanText(card.timetableNote, 120),
        directions,
        ...(notes.length > 0 ? { notes } : {}),
        ...(coverage.length > 0 ? { coverage } : {}),
        imageDataUri: normalizeInlineImage(card.imageDataUri),
        imageCredit: cleanText(card.imageCredit, 80),
        imageCaption: cleanText(card.imageCaption, 40),
        imageSourceUrl: normalizeOptionalImageUrl(card.imageSourceUrl) ?? '',
        footer: cleanText(card.footer, 80),
      };
    }
    case 'journey': {
      const stats =
        normalizeRows(
          card.stats,
          (row) => ({
            label: cleanText(row.label, 12) || '统计',
            value: cleanText(row.value, 16) || '0',
            hint: cleanText(row.hint, 16),
          }),
          6,
        ) ?? [];
      const legs =
        normalizeRows(
          card.legs,
          (row) => ({
            code: cleanText(row.code, 12),
            carType: cleanText(row.carType, 20),
            from: cleanText(row.from, 16),
            to: cleanText(row.to, 16),
            board: cleanText(row.board, 16),
            alight: cleanText(row.alight, 16),
          }),
          40,
        ) ?? [];
      return {
        type: 'journey',
        title: cleanText(card.title, 30) || '旅程结算',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        meta: normalizeTextArray(card.meta, 4, 32),
        stats,
        legs,
        footer: cleanText(card.footer, 80),
      };
    }
    case 'train': {
      const rows = normalizeRows(
        card.rows,
        (row) => {
          const detail = cleanText(row.detail, 40);
          const time = cleanText(row.time, 12);
          const arrive = cleanText(row.arrive, 12);
          const depart = cleanText(row.depart, 12);
          const delay = cleanText(row.delay, 12);
          const rawTone = cleanText(row.tone, 8);
          const tone: '' | 'early' | 'late' | 'ontime' =
            rawTone === 'early' || rawTone === 'late' || rawTone === 'ontime' ? rawTone : '';
          return {
            label: cleanText(row.label, 24) || '车站',
            ...(detail ? { detail } : {}),
            ...(time ? { time } : {}),
            ...(arrive ? { arrive } : {}),
            ...(depart ? { depart } : {}),
            ...(delay ? { delay } : {}),
            tone,
          };
        },
        120,
      );
      const recentUnits =
        normalizeRows(
          card.recentUnits,
          (row) => ({
            date: cleanText(row.date, 10),
            unit: cleanText(row.unit, 24),
            ...(row.coupling === true ? { coupling: true } : {}),
          }),
          10,
        ) ?? [];
      const iconName = cleanText(card.icon, 32);
      return {
        type: 'train',
        title: cleanText(card.title, 30) || '车次',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        tile: normalizeColor(card.tile ?? card.color),
        band: normalizeColor(card.band ?? card.tile ?? card.color),
        glyph: normalizeColor(card.glyph ?? '#FFFFFF'),
        icon: liveryIconPaths24[iconName] ? iconName : 'directions_railway',
        imageDataUri: normalizeInlineImage(card.imageDataUri),
        imageCredit: cleanText(card.imageCredit, 60),
        imageCaption: cleanText(card.imageCaption, 60),
        imageSourceUrl: cleanText(card.imageSourceUrl, 200),
        meta: normalizeTextArray(card.meta, 4, 32),
        schedule: cleanText(card.schedule, 60),
        rows: rows ?? [],
        recentUnits,
        historyTitle: cleanText(card.historyTitle, 24),
        startRank: clampInt(card.startRank, 1, 999, 1),
        footer: cleanText(card.footer, 80),
      };
    }
    case 'result':
      return {
        type: 'result',
        icon: materialIconName(card.icon),
        title: cleanText(card.title, 30) || '结果',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeColor(card.color),
        result: cleanText(card.result, 60) || '—',
        resultLabel: cleanText(card.resultLabel, 20),
        note: cleanText(card.note, 100),
        footer: cleanText(card.footer, 80),
      };
    case 'weather': {
      const current = (card.current ?? {}) as Record<string, unknown>;
      const days = normalizeRows(
        card.days,
        (row) => ({
          label: cleanText(row.label, 8) || '今天',
          low: cleanText(row.low, 8),
          high: cleanText(row.high, 8),
          condition: cleanText(row.condition, 16),
        }),
        5,
      );
      const yesterdayRow = normalizeRows(
        card.yesterday && typeof card.yesterday === 'object' ? [card.yesterday] : [],
        (row) => ({
          label: cleanText(row.label, 8) || '昨天',
          low: cleanText(row.low, 8),
          high: cleanText(row.high, 8),
          condition: cleanText(row.condition, 16),
        }),
        1,
      )?.[0];
      const alerts = normalizeRows(
        card.alerts,
        (row) => ({
          title: cleanText(row.title, 80),
          level: cleanText(row.level, 8),
          type: cleanText(row.type, 16),
          issuedAt: cleanText(row.issuedAt, 24),
        }),
        100,
      )?.filter((alert) => alert.title);
      const sun =
        card.sun && typeof card.sun === 'object'
          ? {
              sunrise: cleanText((card.sun as Record<string, unknown>).sunrise, 8),
              sunset: cleanText((card.sun as Record<string, unknown>).sunset, 8),
              phase: cleanText((card.sun as Record<string, unknown>).phase, 8),
              minutes: normalizeMinutes((card.sun as Record<string, unknown>).minutes),
            }
          : undefined;
      return {
        type: 'weather',
        place: cleanText(card.place, 30) || '当地',
        region: cleanText(card.region, 30),
        date,
        current: {
          temp: cleanText(current.temp, 8) || '--',
          condition: cleanText(current.condition, 16) || '天气未知',
          feels: cleanText(current.feels, 8),
          humidity: cleanText(current.humidity, 8),
          wind: cleanText(current.wind, 24),
        },
        ...(yesterdayRow ? { yesterday: yesterdayRow } : {}),
        days: days ?? [],
        alerts: alerts ?? [],
        sun,
        updated: cleanText(card.updated, 24),
        footer: cleanText(card.footer, 80),
      };
    }
    case 'telegraph': {
      const entries = normalizeRows(
        card.entries,
        (row) => ({
          char: cleanText(row.char, 2),
          code: cleanText(row.code, 8),
        }),
        40,
      );
      return {
        type: 'telegraph',
        date,
        entries: (entries ?? []).filter((entry) => entry.char && /^\d{4}$/.test(entry.code)),
        footer: cleanText(card.footer, 80),
      };
    }
    case 'gb2312': {
      const entries = normalizeRows(
        card.entries,
        (row) => ({
          char: cleanText(row.char, 2),
          area: clampInt(row.area, 1, 94, 1),
          position: clampInt(row.position, 1, 94, 1),
        }),
        40,
      );
      return {
        type: 'gb2312',
        date,
        entries: (entries ?? []).filter((entry) => entry.char),
        footer: cleanText(card.footer, 80),
      };
    }
    case 'couplet':
      return {
        type: 'couplet',
        upper: cleanText(card.upper, 24) || '上联',
        lower: cleanText(card.lower, 24) || '下联',
        horizontal: cleanText(card.horizontal, 24),
        date,
        footer: cleanText(card.footer, 80),
      };
    case 'poi': {
      const coordinates = Array.isArray(card.coordinates)
        ? ([
            clampInt(card.coordinates[0], -30_000_000, 30_000_000, 0),
            clampInt(card.coordinates[1], -30_000_000, 30_000_000, 0),
          ] as [number, number])
        : undefined;
      return {
        type: 'poi',
        label: cleanText(card.label, 40) || '随机地点',
        category: cleanText(card.category, 24),
        color: normalizeSignageColor(card.color),
        description: cleanText(card.description, 220),
        address: cleanText(card.address, 80),
        openingHours: cleanText(card.openingHours, 60),
        coordinates,
        imageUrl: normalizeOptionalImageUrl(card.imageUrl),
        iconUrl: normalizeOptionalImageUrl(card.iconUrl),
        shareUrl: cleanText(card.shareUrl, 500),
        date,
        footer: cleanText(card.footer, 80),
      };
    }
    case 'signage':
      return {
        type: 'signage',
        title: cleanText(card.title, 24) || '随机物料',
        eyebrow: cleanText(card.eyebrow, 40),
        color: normalizeSignageColor(card.color),
        icon: cleanText(card.icon, 24) || 'explore',
        headline: cleanText(card.headline, 40) || '随机物料',
        subline: cleanText(card.subline, 60),
        meta: Array.isArray(card.meta)
          ? card.meta
              .slice(0, 4)
              .map((line) => cleanText(line, 80))
              .filter(Boolean)
          : [],
        imageWidthPx: clampInt(card.imageWidthPx, 1, 8192, 640),
        imageHeightPx: clampInt(card.imageHeightPx, 1, 8192, 480),
        shareUrl: cleanText(card.shareUrl, 200),
        date,
        footer: cleanText(card.footer, 80),
      };
    case 'dice': {
      const sides = clampInt(card.sides, 2, 1000, 6);
      const count = clampInt(card.count, 1, 20, 1);
      const rolls = (Array.isArray(card.rolls) ? card.rolls : [])
        .slice(0, 20)
        .map((roll) => clampInt(roll, 1, sides, 1));
      return {
        type: 'dice',
        count: rolls.length || count,
        sides,
        bonus: clampInt(card.bonus, -1000, 1000, 0),
        rolls: rolls.length > 0 ? rolls : [1],
        total: clampInt(card.total, -20_000, 20_000, 0),
        date,
        footer: cleanText(card.footer, 80),
      };
    }
    default:
      return null;
  }
}

export function buildQqBotCardSvg(card: QqBotCard): string {
  switch (card.type) {
    case 'result':
      return buildResultCard(card);
    case 'weather':
      return buildWeatherCard(card);
    case 'stats':
      return buildStatsCard(card);
    case 'telegraph':
      return buildTelegraphCard(card);
    case 'gb2312':
      return buildGb2312Card(card);
    case 'fortune':
      return buildFortuneCard(card);
    case 'couplet':
      return buildCoupletCard(card);
    case 'poi':
      return buildPoiCard(card);
    case 'signage':
      return buildSignageCard(card);
    case 'dice':
      return buildDiceCard(card);
    case 'train':
      return buildTrainCard(card);
    case 'notice':
      return buildNoticeCard(card);
    case 'station-board':
      return buildBoardCard(card);
    case 'journey':
      return buildJourneyCard(card);
    case 'station':
      return buildStationCard(card);
    case 'station-list':
      return buildStationListCard(card);
    case 'metro-station':
      return buildMetroStationCard(card);
    case 'metro-line':
      return buildMetroLineCard(card);
    default:
      return buildGenericCard(card);
  }
}

function buildGenericCard(card: QqBotCard): string {
  const view = toView(card);
  const descriptionLines = wrapDescription(view.description);
  const meta = layoutMeta(view.meta);
  const descriptionStart = meta.height > 0 ? meta.endY + 24 : 166;
  const descriptionHeight = descriptionLines.length * 30;
  const rowsStart = descriptionStart + descriptionHeight + (descriptionLines.length > 0 ? 20 : 0);
  const rowsHeight = view.rows.length * 58;
  const contentEnd = rowsStart + rowsHeight;
  const height = Math.max(360, contentEnd + 110);

  const description = descriptionLines
    .map(
      (line, index) =>
        `<text x="40" y="${descriptionStart + index * 30}" font-size="18" fill="${colors.textSecondary}">${escapeXml(line)}</text>`,
    )
    .join('');
  const rows = view.rows
    .map((row, index) =>
      renderRow({
        y: rowsStart + index * 58 + 18,
        rank: index + 1,
        label: row.label,
        detail: row.detail,
        value: row.value,
        color: view.color,
      }),
    )
    .join('');

  return buildFrame({
    height,
    color: view.color,
    icon: view.icon,
    iconTile: view.iconTile,
    title: view.title,
    eyebrow: view.eyebrow,
    footer: view.footer,
    body: [meta.svg, description, rows].join(''),
  });
}

/**
 * 车次时刻卡：标题区仍用通用框架，正文是「主题渐变条 + 概览 + 经停表」。
 * 右侧列显示时刻；早点/晚点用绿/红着色，正点与未知用正文色。
 */
/**
 * 车次时刻卡：标题区用通用框架，正文是「主题色带 + 概览 + 竖向线路时间轴」。
 * 时间轴参考地图页的线路信息面板：一条竖线串起全部经停站，首末站实心节点，中间站空心节点。
 * 经停多时自动压缩行高；右侧显示时刻，早点/晚点用颜色在时刻后标注。
 */
/**
 * 车次时刻卡：标题区用通用框架，正文是「主题色带 + 概览 + 竖向线路时间轴 + 最近车底」。
 * 时间轴参考地图页线路信息面板；站数多时自动分 2~3 栏并压缩行高，避免卡片过高、中间留白。
 * 右侧显示到发时刻，早点/晚点用颜色标注。
 */
/**
 * 车次时刻卡：时刻表式布局——左侧「到 / 开」两列对齐的时刻，中间竖向线路图，右侧站名。
 * 参考地图页线路信息面板；站多时自动分 2~3 栏并压缩行高。卡片底部附最近 10 次车底。
 */
/**
 * 车站档案卡：参考随机地点卡的结构——顶部做成车站牌（主题色底 + 电报码徽标 + 站名 + 拼音），
 * 下方是「车站档案」两列属性网格，底部提示离线快照与同城车站入口。
 */
/**
 * 车站档案卡：顶部是车站外观图（没有图时退回主题色车站牌），图上压站名/拼音/路局；
 * 下方依次是一两句简介、「车站档案」两列属性网格、图文署名与同城车站入口。
 */
/**
 * 车站档案卡：顶部是纯图片封面（车站外观图，缺图时用铁路主题的卡片模板占位图），
 * 下方依次是一两句简介（按整行宽度排）、「车站档案」两列属性网格、图文署名与同城车站入口。
 */
/**
 * 通用提示卡：标题图标（如登录/登出）+ 可选的车站封面图 + 标签 + 说明文字。
 * 用于铁路漫游的「上车 / 下车」提示。
 */
/**
 * 车站大屏卡：仿车站 LED 到发屏——深色屏体、等宽列（时刻/车次/终到/车型）、
 * 琥珀色时刻、绿色车次号、底部页码与数据时间。
 */
/**
 * 车站大屏卡：仿车站 LED 到发屏——深色屏体、等宽列（时刻/车次/终到/车型）、
 * 琥珀色时刻、绿色车次号、底部页码与数据时间。
 */
/**
 * 车站大屏卡：仿车站 LED 到发屏——藏蓝色标题栏、深灰/中灰交替行、六列
 * （时刻/车次/始发/终到/经停/状态）；除状态外文字一律白色，颜色只表达班次状态。
 */
/**
 * 车站大屏卡：仿车站 LED 到发屏——藏蓝色标题栏、深灰/深色交替行、六列
 * （时刻/车次/始发/终到/经停/状态，全部居中）；除状态外文字统一白色。
 */
function buildBoardCard(card: BoardCard): string {
  const entries = card.entries.slice(0, 10);
  const directionLabel =
    card.direction === 'arrival' ? '到达' : card.direction === 'all' ? '到发' : '出发';
  const panelX = 40;
  const panelWidth = 640;
  const top = 152;
  const headerHeight = 56;
  const labelY = top + headerHeight + 20;
  const rowsTop = labelY + 15;
  const rowHeight = 36;
  const panelBottom = rowsTop + entries.length * rowHeight + 40;
  const panelHeight = panelBottom - top;
  const height = Math.max(400, panelBottom + 120);
  const white = '#eef4f8';
  const muted = '#8fa3ad';
  const navy = '#16294d';
  const boardBackground = '#181d21';
  const rowDark = '#23282d';
  // 交替行直接使用小表头行（时刻/车次/…）的底色。
  const rowMid = boardBackground;
  const lineColor = '#374148';
  const rightEdge = 660;
  const statusColors: Record<string, string> = {
    ontime: '#6ee7a8',
    late: '#ff7b7b',
    early: '#7cc4ff',
    unknown: '#9aa7ae',
  };
  const centers = {
    time: 100,
    code: 172,
    start: 262,
    end: 370,
    stops: 512,
    status: 630,
  };
  const header = [
    `<rect x="${panelX}" y="${top}" width="${panelWidth}" height="${panelHeight}" rx="20" fill="${boardBackground}"/>`,
    `<path d="M${panelX} ${top + 20} a20 20 0 0 1 20 -20 h600 a20 20 0 0 1 20 20 v${headerHeight - 20} h-640 z" fill="${navy}"/>`,
    `<text x="64" y="${top + 35}" font-size="20" font-weight="700" fill="${white}">${escapeXml(
      shortText(card.station, 16),
    )}<tspan dx="10" font-size="14" font-weight="600" fill="${white}" opacity="0.85">${directionLabel}</tspan></text>`,
    `<text x="${rightEdge}" y="${top + 35}" text-anchor="end" font-size="13" font-weight="600" fill="#b9c8e2">${escapeXml(
      shortText(card.dateLabel, 16),
    )} · ${escapeXml(card.clock)}</text>`,
    ...(
      [
        ['时刻', centers.time],
        ['车次', centers.code],
        ['始发', centers.start],
        ['终到', centers.end],
        ['经停', centers.stops],
        ['状态', centers.status],
      ] as Array<[string, number]>
    ).map(
      ([label, x]) =>
        `<text x="${x}" y="${labelY}" text-anchor="middle" font-size="11" font-weight="600" fill="${muted}">${label}</text>`,
    ),
  ].join('');
  const rows = entries
    .map((entry, index) => {
      const rowTop = rowsTop + index * rowHeight;
      const baseline = rowTop + 23;
      const statusColor = statusColors[entry.statusTone ?? 'unknown'] ?? statusColors.unknown;
      const statusText = entry.status || '—';
      return [
        `<rect x="${panelX}" y="${rowTop}" width="${panelWidth}" height="${rowHeight}" fill="${
          index % 2 === 0 ? rowDark : rowMid
        }"/>`,
        index > 0
          ? `<line x1="64" y1="${rowTop}" x2="${rightEdge}" y2="${rowTop}" stroke="${lineColor}"/>`
          : '',
        `<text x="${centers.time}" y="${baseline}" text-anchor="middle" font-size="17" font-weight="700" fill="${white}" letter-spacing="1">${escapeXml(
          shortText(entry.time, 8),
        )}</text>`,
        `<text x="${centers.code}" y="${baseline}" text-anchor="middle" font-size="16" font-weight="700" fill="${white}" letter-spacing="0.5">${escapeXml(
          shortText(entry.code, 12),
        )}</text>`,
        `<text x="${centers.start}" y="${baseline}" text-anchor="middle" font-size="14" fill="${white}">${escapeXml(
          shortText(entry.startStation ?? '', 6),
        )}</text>`,
        `<text x="${centers.end}" y="${baseline}" text-anchor="middle" font-size="14" fill="${white}">${escapeXml(
          shortText(entry.endStation ?? entry.destination ?? '', 6),
        )}</text>`,
        `<text x="${centers.stops}" y="${baseline}" text-anchor="middle" font-size="10.5" fill="${white}" opacity="0.88">${escapeXml(
          shortText(entry.stops ?? '', 18),
        )}</text>`,
        `<text x="${centers.status}" y="${baseline}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${statusColor}">${escapeXml(
          shortText(statusText, 8),
        )}</text>`,
      ].join('');
    })
    .join('');
  const footer = `<text x="64" y="${panelBottom - 15}" font-size="11" fill="${muted}">共 ${card.total} 趟 · 第 ${card.page}/${card.totalPages} 页 · ${escapeXml(
    shortText(card.footer || '数据：中国铁路 12306 车站大屏', 56),
  )}</text>`;
  return buildFrame({
    height,
    color: '#168F78',
    icon: 'assignment',
    title: `${shortText(card.station, 16)} ${directionLabel}大屏`,
    eyebrow: card.eyebrow || `车站大屏 · ${card.dateLabel} · ${card.clock}`,
    footer: '数据：中国铁路 12306 · 状态由实际时刻推算',
    body: [header, rows, footer].join(''),
  });
}

function buildNoticeCard(card: NoticeCard): string {
  const color = normalizeColor(card.color);
  const image = card.imageDataUri;
  const coverHeight = image ? 200 : 0;
  const coverBottom = 150 + coverHeight;
  const delta = image ? coverHeight + 36 : 0;
  const meta = layoutMeta(card.meta ?? []);
  const descriptionLines = wrapDescription(card.description ?? []);
  const descriptionStart = (meta.height > 0 ? meta.endY + 24 : 166) + delta;
  const stops = (card.stops ?? []).slice(0, 14);
  const stopsTop = descriptionStart + descriptionLines.length * 30 + (stops.length > 0 ? 36 : 0);
  const stopRowHeight = 30;
  const stopsBottom = stopsTop + stops.length * stopRowHeight;
  const noteTop = stopsBottom + (card.stopsNote ? 22 : 0);
  const contentEnd = stops.length > 0 ? noteTop : descriptionStart + descriptionLines.length * 30;
  const height = Math.max(360, contentEnd + 110);
  const stopsHeader = stops.length
    ? [
        `<text x="40" y="${stopsTop - 14}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">${escapeXml(
          shortText(card.stopsTitle || '经停站', 12),
        )}</text>`,
        `<text x="680" y="${stopsTop - 14}" text-anchor="end" font-size="10" fill="${colors.textMuted}">到 / 开</text>`,
      ].join('')
    : '';
  const stopRows = stops
    .map((stop, index) => {
      const y = stopsTop + index * stopRowHeight;
      return [
        `<circle cx="48" cy="${y + 13}" r="4" fill="${color}" opacity="${index === 0 ? 1 : 0.35}"/>`,
        `<text x="64" y="${y + 18}" font-size="14" font-weight="600" fill="${colors.text}">${escapeXml(
          shortText(stop.label, 18),
        )}</text>`,
        stop.detail
          ? `<text x="250" y="${y + 18}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
              shortText(stop.detail, 24),
            )}</text>`
          : '',
        `<text x="680" y="${y + 18}" text-anchor="end" font-size="13" font-weight="600" fill="${colors.textSecondary}">${escapeXml(
          shortText(stop.time ?? '', 16),
        )}</text>`,
        index < stops.length - 1
          ? `<line x1="64" y1="${y + stopRowHeight - 4}" x2="680" y2="${y + stopRowHeight - 4}" stroke="${colors.borderSubtle}"/>`
          : '',
      ].join('');
    })
    .join('');
  const stopsNote = card.stopsNote
    ? `<text x="40" y="${stopsBottom + 14}" font-size="11" fill="${colors.textMuted}">${escapeXml(
        shortText(card.stopsNote, 54),
      )}</text>`
    : '';
  const body = [
    image
      ? [
          '<defs><clipPath id="notice-cover-clip"><rect x="40" y="150" width="640" height="200" rx="20"/></clipPath></defs>',
          `<image x="40" y="150" width="640" height="200" href="${image}" preserveAspectRatio="xMidYMid slice" clip-path="url(#notice-cover-clip)"/>`,
          card.imageCredit
            ? `<text x="40" y="${coverBottom + 20}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
                clipTextToWidth(card.imageCredit, 640, 10.5),
              )}</text>`
            : '',
        ].join('')
      : '',
    `<g transform="translate(0,${delta})">${meta.svg}</g>`,
    ...descriptionLines.map(
      (line, index) =>
        `<text x="40" y="${descriptionStart + index * 30}" font-size="18" fill="${colors.textSecondary}">${escapeXml(
          line,
        )}</text>`,
    ),
    stopsHeader,
    stopRows,
    stopsNote,
  ].join('');
  return buildFrame({
    height,
    color,
    icon: card.icon || 'train',
    title: card.title,
    eyebrow: card.eyebrow || '',
    footer: card.footer || '由雨城通生成',
    body,
  });
}

/**
 * 旅程结算卡：上半部是统计分区（大数字 + 指标 + 说明），下半部列出全部车次的上下车站与时刻。
 */
function buildJourneyCard(card: JourneyCard): string {
  const color = normalizeColor(card.color);
  const meta = layoutMeta(card.meta ?? []);
  const stats = (card.stats ?? []).slice(0, 6);
  const legs = (card.legs ?? []).slice(0, 40);
  const statsTop = meta.height > 0 ? meta.endY + 34 : 178;
  const columns = stats.length >= 4 ? 2 : Math.max(1, stats.length);
  const tileGap = 16;
  const tileWidth = columns === 2 ? (640 - tileGap) / 2 : 640;
  const tileHeight = 78;
  const statRows = Math.max(1, Math.ceil(stats.length / columns));
  const statsBottom = statsTop + statRows * (tileHeight + tileGap) - tileGap;
  const legTop = statsBottom + 44;
  const legRowHeight = 56;
  const legsHeight = legs.length * legRowHeight;
  const height = Math.max(420, legTop + legsHeight + 120);
  const statTiles = stats
    .map((item, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const x = 40 + column * (tileWidth + tileGap);
      const y = statsTop + row * (tileHeight + tileGap);
      return [
        `<rect x="${x}" y="${y}" width="${tileWidth}" height="${tileHeight}" rx="16" fill="${colors.surfaceMuted}"/>`,
        `<text x="${x + 18}" y="${y + 40}" font-size="30" font-weight="700" fill="${color}">${escapeXml(
          shortText(item.value, 12),
        )}</text>`,
        `<text x="${x + 18}" y="${y + 62}" font-size="11" font-weight="600" fill="${colors.textMuted}">${escapeXml(
          shortText(item.label, 14),
        )}${item.hint ? ` · ${escapeXml(shortText(item.hint, 16))}` : ''}</text>`,
      ].join('');
    })
    .join('');
  const legHeader = `<text x="40" y="${legTop - 16}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">全部车次</text>`;
  const legRows = legs
    .map((leg, index) => {
      const y = legTop + index * legRowHeight;
      return [
        `<circle cx="54" cy="${y + 18}" r="12" fill="${color}" opacity="0.14"/>`,
        `<text x="54" y="${y + 22}" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">${index + 1}</text>`,
        `<text x="78" y="${y + 16}" font-size="15" font-weight="700" fill="${colors.text}">${escapeXml(
          shortText(leg.code, 12),
        )}${
          leg.carType
            ? `<tspan dx="6" font-size="10" font-weight="400" fill="${colors.textMuted}">${escapeXml(
                shortText(leg.carType, 20),
              )}</tspan>`
            : ''
        }</text>`,
        `<text x="78" y="${y + 36}" font-size="11.5" fill="${colors.textMuted}">${escapeXml(
          shortText(`${leg.from} → ${leg.to}`, 40),
        )}</text>`,
        `<text x="664" y="${y + 16}" text-anchor="end" font-size="12" font-weight="600" fill="${colors.textSecondary}">${escapeXml(
          shortText(leg.board ?? '', 16),
        )}</text>`,
        `<text x="664" y="${y + 36}" text-anchor="end" font-size="12" fill="${colors.textMuted}">${escapeXml(
          shortText(leg.alight ?? '', 16),
        )}</text>`,
        `<line x1="40" y1="${y + legRowHeight - 8}" x2="680" y2="${y + legRowHeight - 8}" stroke="${colors.borderSubtle}"/>`,
      ].join('');
    })
    .join('');
  return buildFrame({
    height,
    color,
    icon: 'train',
    title: card.title,
    eyebrow: card.eyebrow || '旅程结算',
    footer: card.footer || '由雨城通生成',
    body: [meta.svg, statTiles, legs.length > 0 ? legHeader : '', legRows].join(''),
  });
}

function buildStationCard(card: StationCard): string {
  const color = normalizeColor(card.color);
  const name = shortText(card.name || '车站', 14);
  const coverImage = card.imageDataUri || getCardTemplateDataUri('station-placeholder.svg') || '';
  const coverTop = 150;
  const coverHeight = 240;
  const coverBottom = coverTop + coverHeight;
  const telecode = shortText(card.telecode ?? '', 8).toUpperCase();
  const pinyin = card.pinyin
    ? card.shortPinyin && card.shortPinyin !== card.pinyin
      ? `${card.pinyin}（${card.shortPinyin}）`
      : card.pinyin
    : card.shortPinyin || '';
  const subline = [pinyin, card.bureau, card.sameCityName || card.city].filter(Boolean).join(' · ');
  const introLines = card.intro ? wrapStationIntro(card.intro, 45, 4) : [];
  const introTop = coverBottom + 60;
  const sectionLabelY =
    introLines.length > 0 ? introTop + introLines.length * 24 + 22 : coverBottom + 58;
  const gridItems = [
    { label: '电报码', value: telecode },
    { label: '拼音', value: pinyin },
    { label: '铁路局', value: card.bureau },
    { label: '城市', value: card.sameCityName || card.city },
    { label: '城市码', value: card.cityCode },
    { label: 'TMIS', value: card.tmis || '—' },
    {
      label: '同城车站',
      value:
        card.sameCityCount && card.sameCityCount > 1
          ? `${card.sameCityCount} 站`
          : card.sameCityCount === 1
            ? '1 站'
            : '',
    },
  ].filter((item) => item.value);
  const gridTop = sectionLabelY + 28;
  const rowHeight = 62;
  const gridRows = Math.ceil(gridItems.length / 2);
  const gridBottom = gridTop + Math.max(0, gridRows - 1) * rowHeight + 34;
  const hasCredit = Boolean(card.mediaCredit);
  const hasUpdated = Boolean(card.mediaUpdated);
  const creditY = gridBottom + 18;
  const updatedY = creditY + (hasCredit ? 18 : 0);
  const noteTop = updatedY + (hasUpdated ? 22 : 0) + 10;
  const noteText = !card.tmis
    ? '本地快照暂无 TMIS（rail.re 车站表更新至 2023-03）'
    : card.sameCityCount && card.sameCityCount > 1
      ? `同城 ${card.sameCityCount} 站 · 发送「同城 ${card.sameCityName || card.city}」查看全部`
      : '数据来自本地车站快照，不联网也能查询';
  const height = noteTop + 52 + 120;
  const body = [
    '<defs><clipPath id="station-cover-clip"><rect x="40" y="' +
      coverTop +
      '" width="640" height="' +
      coverHeight +
      '" rx="20"/></clipPath></defs>',
    coverImage
      ? `<image x="40" y="${coverTop}" width="640" height="${coverHeight}" href="${coverImage}" preserveAspectRatio="xMidYMid slice" clip-path="url(#station-cover-clip)"/>`
      : `<rect x="40" y="${coverTop}" width="640" height="${coverHeight}" rx="20" fill="${color}"/>`,
    subline
      ? `<text x="40" y="${coverBottom + 32}" font-size="12.5" fill="${colors.textMuted}">${escapeXml(
          shortText(subline, 46),
        )}</text>`
      : '',
    ...introLines.map((line, index) => {
      const isLast = index === introLines.length - 1;
      const glyphs = Array.from(line);
      // 用「字距」把整行摊到 640px 内容宽：中文按 14px、数字/英文按约 7.4px 估宽，
      // 这样数字不会被拉成「1 9 0 1」，同时避免右侧留白。
      const naturalWidth = glyphs.reduce((sum, glyph) => sum + glyphAdvance(glyph), 0);
      const rawSpacing = (640 - naturalWidth) / Math.max(1, glyphs.length - 1);
      // 只拉伸「满行」：末行不拉；数字/英文较多的行自然宽度小、强行拉伸会把数字拉散，也不拉。
      const shouldJustify = !isLast && glyphs.length > 1 && rawSpacing > 0.05 && rawSpacing <= 1.6;
      const spacing = shouldJustify ? rawSpacing : 0;
      const spacingAttr = spacing > 0.05 ? ` letter-spacing="${spacing.toFixed(2)}"` : '';
      return `<text x="40" y="${introTop + index * 24}" font-size="14" fill="${colors.textSecondary}"${spacingAttr}>${escapeXml(line)}</text>`;
    }),
    `<text x="40" y="${sectionLabelY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">车站档案</text>`,
    ...gridItems.map((item, index) => {
      const x = index % 2 === 0 ? 40 : 360;
      const y = gridTop + Math.floor(index / 2) * rowHeight;
      return [
        `<text x="${x}" y="${y}" font-size="11" font-weight="600" letter-spacing="1" fill="${colors.textMuted}">${escapeXml(
          item.label,
        )}</text>`,
        `<text x="${x}" y="${y + 25}" font-size="19" font-weight="700" fill="${colors.text}">${escapeXml(
          shortText(item.value ?? '', 22),
        )}</text>`,
      ].join('');
    }),
    hasCredit
      ? `<text x="40" y="${creditY}" font-size="11" fill="${colors.textMuted}">${escapeXml(
          clipTextToWidth(card.mediaCredit ?? '', 640, 11),
        )}</text>`
      : '',
    hasUpdated
      ? `<text x="40" y="${updatedY}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
          clipTextToWidth(card.mediaUpdated ?? '', 640, 10.5),
        )}</text>`
      : '',
    `<rect x="40" y="${noteTop}" width="640" height="52" rx="16" fill="${colors.surfaceMuted}"/>`,
    `<text x="60" y="${noteTop + 32}" font-size="13" fill="${colors.textSecondary}">${escapeXml(
      shortText(noteText, 40),
    )}</text>`,
  ].join('');

  return buildFrame({
    height,
    color,
    icon: 'train',
    title: name,
    eyebrow: card.eyebrow || '车站档案',
    footer: card.footer || '数据：中国铁路 12306 · rail.re',
    body,
  });
}

/**
 * 同城车站卡：城市封面 + 站名/电报码 chip 网格。
 * chip 按内容自适应宽度并自动换行，一次放下全部同城站，不再分页。
 */
function buildStationListCard(card: StationListCard): string {
  const color = normalizeColor(card.color);
  const image = card.imageDataUri;
  const coverTop = 150;
  const coverHeight = 180;
  const coverBottom = coverTop + coverHeight;
  const contentTop = image ? coverBottom + (card.imageCredit ? 38 : 26) : 166;
  const labelY = contentTop;
  const chipsTop = labelY + 28;
  const maxWidth = 640;
  const gapX = 10;
  const gapY = 9;
  const chipHeight = 38;
  const stations = (card.stations ?? []).slice(0, 120);
  const chips: Array<{
    x: number;
    y: number;
    width: number;
    name: string;
    code: string;
    nameWidth: number;
  }> = [];
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  for (const station of stations) {
    const name = shortText(station.name, 10);
    const code = shortText(station.code ?? '', 6).toUpperCase();
    const nameWidth = estimateTextWidth(name, 13.5);
    const codeWidth = code ? estimateTextWidth(code, 9) : 0;
    // 站名和电报码横向排列：站名加粗，电报码用更小的字号跟在后面。
    const width = Math.max(58, 28 + nameWidth + (code ? 8 + codeWidth : 0));
    if (cursorX > 0 && cursorX + width > maxWidth) {
      cursorX = 0;
      cursorY += rowHeight + gapY;
      rowHeight = 0;
    }
    chips.push({ x: cursorX, y: cursorY, width, name, code, nameWidth });
    cursorX += width + gapX;
    rowHeight = Math.max(rowHeight, chipHeight);
  }
  const gridHeight = stations.length > 0 ? cursorY + rowHeight : 0;
  const gridBottom = chipsTop + gridHeight;
  const height = Math.max(380, gridBottom + 120);
  const sections = [
    image
      ? [
          '<defs><clipPath id="station-list-cover-clip"><rect x="40" y="150" width="640" height="180" rx="20"/></clipPath></defs>',
          `<image x="40" y="150" width="640" height="180" href="${image}" preserveAspectRatio="xMidYMid slice" clip-path="url(#station-list-cover-clip)"/>`,
          card.imageCredit
            ? `<text x="40" y="${coverBottom + 18}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
                clipTextToWidth(card.imageCredit, 640, 10.5),
              )}</text>`
            : '',
        ].join('')
      : '',
    `<text x="40" y="${labelY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">同城车站</text>`,
    `<text x="680" y="${labelY}" text-anchor="end" font-size="11" fill="${colors.textMuted}">共 ${card.count || stations.length} 站</text>`,
    ...chips.map((chip) => {
      const x = 40 + chip.x;
      const y = chipsTop + chip.y;
      return [
        `<rect x="${x}" y="${y}" width="${chip.width}" height="${chipHeight}" rx="11" fill="${colors.surfaceMuted}" stroke="${colors.borderSubtle}"/>`,
        `<text x="${x + 12}" y="${y + 24}" font-size="13.5" font-weight="700" fill="${colors.text}">${escapeXml(
          chip.name,
        )}</text>`,
        chip.code
          ? `<text x="${x + 12 + chip.nameWidth + 8}" y="${y + 23}" font-size="9.5" font-weight="600" letter-spacing="0.5" fill="${colors.textMuted}">${escapeXml(
              chip.code,
            )}</text>`
          : '',
      ].join('');
    }),
  ].join('');
  return buildFrame({
    height,
    color,
    icon: 'location_on',
    title: card.title || `${card.city} 同城车站`,
    eyebrow: card.eyebrow || '同城车站',
    footer: card.footer || '数据：中国铁路 12306 · rail.re',
    body: sections,
  });
}

/** 首班文本：有工作日/休息日或夏/冬季分开时保留标签，否则「首班06:00」。 */
function metroFirstText(direction: MetroTimetableDirection): string {
  const workday = direction.firstWorkday ?? '';
  const restday = direction.firstRestday ?? '';
  if (workday || restday) {
    return `首班 工作日${workday || direction.first || '—'} / 休息日${restday || direction.first || '—'}`;
  }
  const summer = direction.firstSummer ?? '';
  const winter = direction.firstWinter ?? '';
  if (summer || winter) {
    return `首班 夏季${summer || direction.first || '—'} / 冬季${winter || direction.first || '—'}`;
  }
  return direction.first ? `首班${direction.first}` : '';
}

/** 末班文本：夏/冬季优先，其次工作日/休息日，最后普通末班。 */
function metroLastText(direction: MetroTimetableDirection): string {
  const summer = direction.lastSummer ?? '';
  const winter = direction.lastWinter ?? '';
  if (summer || winter) {
    return `末班 夏季${summer || direction.last || '—'} / 冬季${winter || direction.last || '—'}`;
  }
  const workday = direction.lastWorkday ?? '';
  const restday = direction.lastRestday ?? '';
  if (workday || restday) {
    return `末班 工作日${workday || direction.last || '—'} / 休息日${restday || direction.last || '—'}`;
  }
  return direction.last ? `末班${direction.last}` : '';
}

function metroDirectionTimes(direction: MetroTimetableDirection): string {
  return [metroFirstText(direction), metroLastText(direction)].filter(Boolean).join(' ');
}

function metroDirectionTitle(direction: MetroTimetableDirection): string {
  const lineName = direction.lineName ? `${shortText(direction.lineName, 10)} ` : '';
  const terminal =
    direction.direction === 'up' ? '上行' : direction.direction === 'down' ? '下行' : '';
  return `${lineName}${terminal ? `${terminal} ` : ''}往${shortText(direction.destination, 12)}`;
}

/**
 * 地铁车站卡：参照铁路车站档案卡版式。
 * 线路色图标块 + 线路色带 + meta chips + 所属线路色点 chips + 两列档案网格 + 首末班方向表。
 */
function buildMetroStationCard(card: MetroStationCard): string {
  const color = normalizeColor(card.color);
  const lines = card.lines.slice(0, 6);
  const transfer = (card.transfer ?? []).slice(0, 6);
  const imageTop = 150;
  const imageHeight = 200;
  const hasImage = Boolean(card.imageDataUri);
  const imageCaption = [card.imageCaption, card.imageCredit].filter(Boolean).join(' · ');
  const contentStart = hasImage ? imageTop + imageHeight + (imageCaption ? 36 : 22) : 156;
  const coverSvg = hasImage
    ? [
        `<defs><clipPath id="metro-station-cover-clip"><rect x="40" y="${imageTop}" width="640" height="${imageHeight}" rx="20"/></clipPath></defs>`,
        `<image x="40" y="${imageTop}" width="640" height="${imageHeight}" href="${card.imageDataUri}" preserveAspectRatio="xMidYMid slice" clip-path="url(#metro-station-cover-clip)"/>`,
        imageCaption
          ? `<text x="40" y="${imageTop + imageHeight + 18}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
              clipTextToWidth(imageCaption, 640, 10.5),
            )}</text>`
          : '',
      ].join('')
    : '';
  const metaItems = [
    `${lines.length} 条线路`,
    `可换乘 ${Math.max(transfer.length, Math.max(0, lines.length - 1))} 条`,
    '官方数据',
    card.status || '',
  ].filter(Boolean);
  const meta = layoutMeta(metaItems, contentStart);

  // 所属线路：带线路色小圆点的 chips，自动换行。
  let lineChipsSvg = '';
  let lineChipsBottom = meta.height > 0 ? meta.endY : contentStart;
  const lineLabelY = lineChipsBottom + 22;
  if (lines.length > 0) {
    const chips: string[] = [];
    let cursorX = 40;
    let cursorY = lineLabelY + 16;
    for (const line of lines) {
      const name = shortText(line.name, 12);
      const width = Math.max(84, 32 + estimateTextWidth(name, 13.5));
      if (cursorX > 40 && cursorX + width > 680) {
        cursorX = 40;
        cursorY += 36;
      }
      chips.push(
        `<rect x="${cursorX}" y="${cursorY}" width="${width}" height="30" rx="15" fill="${colors.surfaceMuted}"/>` +
          `<circle cx="${cursorX + 16}" cy="${cursorY + 15}" r="5" fill="${normalizeColor(line.color)}"/>` +
          `<text x="${cursorX + 28}" y="${cursorY + 20}" font-size="13.5" font-weight="700" fill="${colors.text}">${escapeXml(name)}</text>`,
      );
      cursorX += width + 8;
    }
    lineChipsSvg =
      `<text x="40" y="${lineLabelY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">所属线路</text>` +
      chips.join('');
    lineChipsBottom = cursorY + 30;
  }

  // 车站档案：两列属性网格（参照铁路车站卡）。
  const exitCodes = (card.exits?.codes ?? []).filter(Boolean);
  const gridItems = [
    { label: '城市', value: card.city },
    {
      label: '运营单位',
      value: (card.operators ?? []).join('；'),
    },
    {
      label: '出入口',
      value: card.exits
        ? `${card.exits.count} 个${exitCodes.length > 0 ? ` · ${exitCodes.join('/')}` : ''}`
        : '',
    },
    { label: '换乘', value: transfer.length > 0 ? transfer.join('、') : '' },
    { label: '数据来源', value: card.dataSource || 'CGo OpenMap' },
    { label: '更新时间', value: card.updatedAt ?? '' },
  ].filter((item) => item.value);
  const gridLabelY = lineChipsBottom + 34;
  const gridTop = gridLabelY + 26;
  const gridRowHeight = 58;
  const gridRows = Math.max(1, Math.ceil(gridItems.length / 2));
  const gridBottom = gridTop + (gridRows - 1) * gridRowHeight + 34;
  const gridSvg = gridItems
    .map((item, index) => {
      const x = index % 2 === 0 ? 40 : 360;
      const y = gridTop + Math.floor(index / 2) * gridRowHeight;
      return (
        `<text x="${x}" y="${y}" font-size="11" font-weight="600" letter-spacing="1" fill="${colors.textMuted}">${escapeXml(item.label)}</text>` +
        `<text x="${x}" y="${y + 25}" font-size="18" font-weight="700" fill="${colors.text}">${escapeXml(
          clipTextToWidth(item.value, 300, 18),
        )}</text>`
      );
    })
    .join('');
  const archiveSvg =
    `<text x="40" y="${gridLabelY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">车站档案</text>` +
    gridSvg;

  // 首末班：按方向逐行，终点站 + 首末班；有工作日/休息日、夏/冬季时标签化。
  const directions = (card.directions ?? []).slice(0, 6);
  const timetableLabelY = gridBottom + 26;
  const timetableTop = timetableLabelY + 24;
  const timetableRows: string[] = [];
  if (directions.length > 0) {
    directions.forEach((direction, index) => {
      const y = timetableTop + index * 34;
      timetableRows.push(
        `<text x="40" y="${y}" font-size="13.5" fill="${colors.textSecondary}">${escapeXml(
          clipTextToWidth(metroDirectionTitle(direction), 300, 13.5),
        )}</text>` +
          `<text x="680" y="${y}" text-anchor="end" font-size="12.5" fill="${colors.text}">${escapeXml(
            clipTextToWidth(metroDirectionTimes(direction) || '—', 330, 12.5),
          )}</text>`,
      );
    });
  } else {
    const note = card.timetableAvailable === false ? card.timetableNote : '';
    timetableRows.push(
      `<text x="40" y="${timetableTop}" font-size="13" fill="${colors.textMuted}">${escapeXml(
        shortText(note || '暂未收录，以车站现场/官网为准', 50),
      )}</text>`,
    );
  }
  const timetableBottom = timetableTop + Math.max(1, directions.length) * 34;
  const timetableSource =
    directions.length > 0 && card.timetableSource
      ? `<text x="40" y="${timetableBottom + 4}" font-size="10.5" fill="${colors.textMuted}">首末班来源：${escapeXml(
          shortText(card.timetableSource, 62),
        )}</text>`
      : '';
  const timetableSvg =
    `<text x="40" y="${timetableLabelY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">首末班</text>` +
    timetableRows.join('') +
    timetableSource;
  const contentBottom = timetableBottom + (timetableSource ? 22 : 0);
  const height = Math.max(360, contentBottom + 118);

  return buildFrame({
    height,
    color,
    icon: 'train',
    title: card.name,
    eyebrow: `${card.city} · 地铁站${card.status ? ` · ${card.status}` : ''}`,
    footer: card.footer || 'CGo OpenMap · AGPL-3.0 / ODbL',
    body: [
      `<rect x="40" y="142" width="640" height="4" rx="2" fill="${color}"/>`,
      coverSvg,
      meta.svg,
      lineChipsSvg,
      archiveSvg,
      timetableSvg,
    ].join(''),
  });
}

/**
 * 地铁线路卡：参照火车班次卡版式。
 * 线路色带 + meta chips + 首末班摘要 + 纵向站序时间轴（换乘站粗圆点、未开通灰显、终点加粗）。
 */
function buildMetroLineCard(card: MetroLineCard): string {
  const color = normalizeColor(card.color);
  const stations = card.stations.slice(0, 60);
  const stationCount = card.stationCount || stations.length;
  const imageTop = 150;
  const imageHeight = 200;
  const hasImage = Boolean(card.imageDataUri);
  const imageCaption = [card.imageCaption, card.imageCredit].filter(Boolean).join(' · ');
  const contentStart = hasImage ? imageTop + imageHeight + (imageCaption ? 36 : 22) : 156;
  const coverSvg = hasImage
    ? [
        `<defs><clipPath id="metro-line-cover-clip"><rect x="40" y="${imageTop}" width="640" height="${imageHeight}" rx="20"/></clipPath></defs>`,
        `<image x="40" y="${imageTop}" width="640" height="${imageHeight}" href="${card.imageDataUri}" preserveAspectRatio="xMidYMid slice" clip-path="url(#metro-line-cover-clip)"/>`,
        imageCaption
          ? `<text x="40" y="${imageTop + imageHeight + 18}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
              clipTextToWidth(imageCaption, 640, 10.5),
            )}</text>`
          : '',
      ].join('')
    : '';
  const metaItems = [
    card.firstStation && card.lastStation
      ? `${shortText(card.firstStation, 12)} — ${shortText(card.lastStation, 12)}`
      : '',
    `${stationCount} 站`,
    card.status || '',
    card.operator ? shortText(card.operator, 18) : '',
  ].filter(Boolean);
  const meta = layoutMeta(metaItems, contentStart);
  let cursorY = (meta.height > 0 ? meta.endY : contentStart) + 22;
  const sections: string[] = [
    `<rect x="40" y="142" width="640" height="4" rx="2" fill="${color}"/>`,
    coverSvg,
    meta.svg,
  ];

  // 首末班摘要（线路两端站生成的方向）。
  const directions = (card.directions ?? []).slice(0, 4);
  sections.push(
    `<text x="40" y="${cursorY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">首末班</text>`,
  );
  cursorY += 24;
  if (directions.length > 0) {
    for (const direction of directions) {
      sections.push(
        `<text x="40" y="${cursorY}" font-size="13" fill="${colors.textSecondary}">${escapeXml(
          clipTextToWidth(metroDirectionTitle(direction), 260, 13),
        )}</text>` +
          `<text x="680" y="${cursorY}" text-anchor="end" font-size="12.5" fill="${colors.text}">${escapeXml(
            clipTextToWidth(metroDirectionTimes(direction) || '—', 360, 12.5),
          )}</text>`,
      );
      cursorY += 26;
    }
    if (card.timetableSource) {
      sections.push(
        `<text x="40" y="${cursorY}" font-size="10.5" fill="${colors.textMuted}">首末班来源：${escapeXml(
          shortText(card.timetableSource, 62),
        )}</text>`,
      );
      cursorY += 20;
    }
  } else {
    sections.push(
      `<text x="40" y="${cursorY}" font-size="13" fill="${colors.textMuted}">${escapeXml(
        shortText(card.timetableNote || '该城市暂未收录首末班数据', 52),
      )}</text>`,
    );
    cursorY += 26;
  }

  // 站序时间轴：最多展示 28 站，中间省略时单独一行。
  cursorY += 14;
  sections.push(
    `<text x="40" y="${cursorY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">站序</text>`,
  );
  let timelineTop = cursorY + 22;
  const timelineItems = sampleMetroTimelineStations(stations, 28);
  const rowHeight = 26;
  const railX = 110;
  const nameX = 128;
  const nodeRadius = 4.5;
  const rowSvg: string[] = [];
  const runs: Array<{ start: number; end: number }> = [];
  // 贯通/共线覆盖：每条相关线路一条平行色带 + 小圆点；cross-city-transfer 机器人不会传。
  const coverageEntries = (card.coverage ?? []).slice(0, 3).map((entry, index) => ({
    lineName: entry.lineName,
    color: normalizeColor(entry.color),
    stations: new Set(entry.stations),
    extensionStations: Array.isArray(entry.extensionStations) ? entry.extensionStations : [],
    junction: entry.junction || '',
    terminal: entry.terminal || '',
    side: entry.side === 'head' || entry.side === 'tail' ? entry.side : '',
    range: entry.note
      ? entry.note.split('（')[0]
      : entry.stations[0] && entry.stations.length > 1
        ? `${entry.stations[0]}—${entry.stations[entry.stations.length - 1]}`
        : entry.stations[0] || '',
    coverageRange:
      Array.isArray(entry.extensionStations) && entry.extensionStations.length > 0
        ? [entry.junction, entry.terminal].filter(Boolean).join('—')
        : '',
    offset: railX + 16 + index * 11,
  }));
  const coverageByStation = new Map<string, typeof coverageEntries>();
  for (const entry of coverageEntries) {
    for (const stationName of entry.stations) {
      const list = coverageByStation.get(stationName) ?? [];
      list.push(entry);
      coverageByStation.set(stationName, list);
    }
  }
  // 贯通区段按“线路图延伸”：在站序列表头/尾用相关线路颜色继续画延伸站，
  // 而不是在卡片底部另起一块。接轨站靠近列表头就延伸到头部，靠近尾部就延伸到尾部。
  const extensionSideIndex = new Map<string, number>();
  timelineItems.forEach((item, index) => {
    if (item.kind === 'station') {
      extensionSideIndex.set(item.station.name, index);
    }
  });
  const headExtensionEntries: typeof coverageEntries = [];
  const tailExtensionEntries: typeof coverageEntries = [];
  for (const entry of coverageEntries) {
    if (entry.extensionStations.length === 0) {
      continue;
    }
    const junctionIndex = extensionSideIndex.get(entry.junction) ?? -1;
    const side =
      entry.side ||
      (junctionIndex >= 0 && junctionIndex <= (timelineItems.length - 1) / 2 ? 'head' : 'tail');
    if (side === 'head') {
      headExtensionEntries.push(entry);
    } else {
      tailExtensionEntries.push(entry);
    }
  }
  const headExtensionRowCount = headExtensionEntries.reduce(
    (total, entry) => total + 1 + entry.extensionStations.length,
    0,
  );
  const tailExtensionRowCount = tailExtensionEntries.reduce(
    (total, entry) => total + 1 + entry.extensionStations.length,
    0,
  );
  // 头部延伸站会占用站序列表上方空间，主站序整体下移。
  timelineTop = cursorY + 22 + headExtensionRowCount * rowHeight;

  let runStart = -1;
  timelineItems.forEach((item, index) => {
    const y = timelineTop + index * rowHeight;
    if (item.kind === 'ellipsis') {
      rowSvg.push(
        `<text x="${railX}" y="${y + 4}" text-anchor="middle" font-size="11" fill="${colors.textMuted}">⋯</text>` +
          `<text x="${nameX}" y="${y + 4}" font-size="11.5" fill="${colors.textMuted}">…… 中间 ${item.count} 站略 ……</text>`,
      );
      if (runStart >= 0) {
        runs.push({ start: runStart, end: index - 1 });
        runStart = -1;
      }
      return;
    }
    if (runStart < 0) {
      runStart = index;
    }
    const station = item.station;
    const unopened = station.opened === false;
    const transferNames = station.transfer ?? [];
    const isTransfer = station.isTransfer === true || transferNames.length > 0;
    const isTerminal = item.terminal;
    const name = shortText(station.name, 12);
    const nameFill = unopened ? colors.textMuted : colors.text;
    const note = unopened
      ? '未开通'
      : transferNames.length > 0
        ? `换乘 ${transferNames.join('、')}`
        : isTransfer
          ? '换乘站'
          : isTerminal
            ? item.firstTerminal
              ? '始发'
              : '终到'
            : '';
    const node = isTransfer
      ? `<circle cx="${railX}" cy="${y}" r="${nodeRadius + 1.5}" fill="${color}"/><circle cx="${railX}" cy="${y}" r="${nodeRadius - 1.5}" fill="#FFFFFF"/>`
      : `<circle cx="${railX}" cy="${y}" r="${nodeRadius}" fill="${unopened ? colors.accentGray : color}"/>`;
    const coverageDots = (coverageByStation.get(station.name) ?? [])
      .map((entry) => `<circle cx="${entry.offset}" cy="${y}" r="2.8" fill="${entry.color}"/>`)
      .join('');
    rowSvg.push(
      `<text x="${railX - 20}" y="${y + 4}" text-anchor="end" font-size="10" fill="${colors.textMuted}">${String(
        item.originalIndex + 1,
      ).padStart(2, '0')}</text>` +
        node +
        coverageDots +
        `<text x="${nameX}" y="${y + 5}" font-size="14" font-weight="${isTerminal ? 700 : 500}" fill="${nameFill}">${escapeXml(name)}</text>` +
        (note
          ? `<text x="680" y="${y + 4}" text-anchor="end" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
              clipTextToWidth(note, 260, 10.5),
            )}</text>`
          : ''),
    );
  });
  if (runStart >= 0) {
    runs.push({ start: runStart, end: timelineItems.length - 1 });
  }
  const railSvg = runs
    .filter((run) => run.end > run.start)
    .map((run) => {
      const startY = timelineTop + run.start * rowHeight;
      const endY = timelineTop + run.end * rowHeight;
      return `<line x1="${railX}" y1="${startY}" x2="${railX}" y2="${endY}" stroke="${color}" stroke-width="3" stroke-linecap="round"/>`;
    })
    .join('');
  // 覆盖色带只画在「当前可见且连续」的站序段上；中间省略时两端各画一段。
  const coverageRailSvg = coverageEntries
    .map((entry) => {
      const visible = timelineItems
        .map((item, index) =>
          item.kind === 'station' && entry.stations.has(item.station.name) ? index : -1,
        )
        .filter((index) => index >= 0);
      const segments: Array<{ start: number; end: number }> = [];
      let segmentStart = -1;
      let previous = -2;
      for (const index of visible) {
        if (index !== previous + 1) {
          if (segmentStart >= 0) {
            segments.push({ start: segmentStart, end: previous });
          }
          segmentStart = index;
        }
        previous = index;
      }
      if (segmentStart >= 0) {
        segments.push({ start: segmentStart, end: previous });
      }
      return segments
        .filter((segment) => segment.end >= segment.start)
        .map((segment) => {
          const startY = timelineTop + segment.start * rowHeight;
          const endY = timelineTop + segment.end * rowHeight;
          return segment.end === segment.start
            ? `<circle cx="${entry.offset}" cy="${startY}" r="3.2" fill="${entry.color}"/>`
            : `<line x1="${entry.offset}" y1="${startY}" x2="${entry.offset}" y2="${endY}" stroke="${entry.color}" stroke-width="3" stroke-linecap="round"/>`;
        })
        .join('');
    })
    .join('');
  const timelineSvg = coverageRailSvg + railSvg + rowSvg.join('');
  const mainBottom = timelineTop + timelineItems.length * rowHeight;

  // 贯通区段按线路图延伸：在站序列头/尾继续画相关线路颜色的延伸站（如 13 号线头部向开发区延伸）。
  const buildExtensionRows = (
    entries: typeof coverageEntries,
    startY: number,
    position: 'head' | 'tail',
  ): string => {
    const parts: string[] = [];
    let y = startY;
    for (const entry of entries) {
      parts.push(
        `<text x="40" y="${y + 15}" font-size="11" font-weight="700" fill="${entry.color}">${escapeXml(
          clipTextToWidth(
            `贯通区段 · ${shortText(entry.lineName, 16)}${entry.terminal ? `（往${entry.terminal}）` : ''}`,
            360,
            11,
          ),
        )}</text>`,
      );
      y += rowHeight;
      const names =
        position === 'head' ? [...entry.extensionStations].reverse() : entry.extensionStations;
      const firstStationY = y;
      for (const stationName of names) {
        parts.push(
          `<circle cx="${railX}" cy="${y}" r="${nodeRadius}" fill="${entry.color}"/>` +
            `<text x="${nameX}" y="${y + 5}" font-size="14" font-weight="500" fill="${colors.textSecondary}">${escapeXml(
              shortText(stationName, 12),
            )}</text>`,
        );
        y += rowHeight;
      }
      const lastStationY = y - rowHeight;
      if (names.length > 0) {
        const connectTop = position === 'head' ? firstStationY : mainBottom - rowHeight;
        const connectBottom = position === 'head' ? timelineTop : lastStationY;
        parts.push(
          `<line x1="${railX}" y1="${connectTop}" x2="${railX}" y2="${connectBottom}" stroke="${entry.color}" stroke-width="3" stroke-linecap="round"/>`,
        );
      }
    }
    return parts.join('');
  };
  const headExtensionSvg =
    headExtensionEntries.length > 0
      ? buildExtensionRows(headExtensionEntries, cursorY + 22, 'head')
      : '';
  const tailExtensionSvg =
    tailExtensionEntries.length > 0
      ? buildExtensionRows(tailExtensionEntries, mainBottom, 'tail')
      : '';
  const extensionSvg = headExtensionSvg + tailExtensionSvg;
  const timelineBottom = mainBottom + tailExtensionRowCount * rowHeight;

  // 图例：本线 + 最多 3 条贯通/共线覆盖（本线与相关线各自的覆盖区段）。
  const legendItems = [
    {
      name: card.name,
      color,
      range:
        card.firstStation && card.lastStation
          ? `${shortText(card.firstStation, 10)}—${shortText(card.lastStation, 10)}`
          : '',
    },
    ...coverageEntries.map((entry) => ({
      name: entry.lineName,
      color: entry.color,
      range: entry.coverageRange || entry.range,
    })),
  ];
  let legendX = 40;
  let legendY = timelineBottom + 16;
  const legendParts: string[] = [];
  for (const item of legendItems) {
    const label = item.range
      ? `${shortText(item.name, 14)}（${shortText(item.range, 16)}）`
      : shortText(item.name, 14);
    const width = 18 + estimateTextWidth(label, 11.5);
    if (legendX > 40 && legendX + width > 680) {
      legendX = 40;
      legendY += 20;
    }
    legendParts.push(
      `<circle cx="${legendX + 4}" cy="${legendY - 4}" r="4" fill="${item.color}"/>` +
        `<text x="${legendX + 14}" y="${legendY}" font-size="11.5" fill="${colors.textSecondary}">${escapeXml(label)}</text>`,
    );
    legendX += width + 10;
  }
  const legendSvg = legendParts.length > 0 ? legendParts.join('') : '';
  const legendBottom = legendY + 6;

  // 直通/共线紧凑说明（最多 2 条）。
  const notes = (card.notes ?? []).slice(0, 2);
  const notesTop = timelineBottom + (legendSvg ? legendBottom - timelineBottom + 10 : 18);
  const notesSvg = notes
    .map(
      (note, index) =>
        `<text x="40" y="${notesTop + index * 22}" font-size="12" fill="${colors.textMuted}">${escapeXml(
          clipTextToWidth(note, 640, 12),
        )}</text>`,
    )
    .join('');
  const height = Math.max(420, notesTop + Math.max(0, notes.length) * 22 + 112);

  return buildFrame({
    height,
    color,
    icon: 'train',
    title: card.name,
    eyebrow: card.eyebrow || `${card.city} · 地铁线路`,
    footer: card.footer || 'CGo OpenMap · AGPL-3.0 / ODbL',
    body: [...sections, timelineSvg, extensionSvg, legendSvg, notesSvg].join(''),
  });
}

/**
 * 站序采样：最多展示 28 站。超出时保留首 14 + 尾 14，中间插一行「中间 N 站略」。
 */
function sampleMetroTimelineStations(
  stations: Array<{ name: string; transfer?: string[]; isTransfer?: boolean; opened?: boolean }>,
  limit = 28,
): Array<
  | {
      kind: 'station';
      station: { name: string; transfer?: string[]; isTransfer?: boolean; opened?: boolean };
      originalIndex: number;
      terminal: boolean;
      firstTerminal: boolean;
    }
  | { kind: 'ellipsis'; count: number }
> {
  if (stations.length <= limit) {
    return stations.map((station, index) => ({
      kind: 'station' as const,
      station,
      originalIndex: index,
      terminal: index === 0 || index === stations.length - 1,
      firstTerminal: index === 0,
    }));
  }
  const half = Math.floor(limit / 2);
  const head = stations.slice(0, half).map((station, index) => ({
    kind: 'station' as const,
    station,
    originalIndex: index,
    terminal: index === 0,
    firstTerminal: index === 0,
  }));
  const tailStart = stations.length - half;
  const tail = stations.slice(tailStart).map((station, index) => ({
    kind: 'station' as const,
    station,
    originalIndex: tailStart + index,
    terminal: tailStart + index === stations.length - 1,
    firstTerminal: false,
  }));
  return [...head, { kind: 'ellipsis', count: stations.length - limit }, ...tail];
}

/**
 * 车站简介换行：按固定字数贪心切行（不为了均分而缩短每行），末行不拉伸，
 * 其余行用 textLength 撑满内容宽度，避免右侧留白。
 */
/** 估算单个字符在 14px 字号下的前进宽度（中文全角 14，数字/英文约 7.4）。 */
function glyphAdvance(glyph: string): number {
  if (/[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(glyph)) {
    return 14;
  }
  if (/[0-9A-Za-z]/u.test(glyph)) {
    return 7.4;
  }
  if (/\s/u.test(glyph)) {
    return 3.5;
  }
  return 7;
}

function wrapStationIntro(value: string, maxChars: number, maxLines: number): string[] {
  const chars = Array.from(value.trim());
  const lines: string[] = [];
  let index = 0;
  while (index < chars.length) {
    let end = Math.min(chars.length, index + maxChars);
    // 不要把数字或英文单词从中间劈开（例如 19|57 年）。
    while (
      end < chars.length &&
      end > index + 1 &&
      /[0-9A-Za-z]/u.test(chars[end - 1]) &&
      /[0-9A-Za-z]/u.test(chars[end])
    ) {
      end -= 1;
    }
    lines.push(chars.slice(index, end).join(''));
    index = end;
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    const lastLine = Array.from(lines[maxLines - 1]);
    lastLine.pop();
    lines[maxLines - 1] = `${lastLine.join('')}…`;
  }
  return lines;
}

function buildTrainCard(card: TrainCard): string {
  const color = normalizeColor(card.color);
  const tile = normalizeColor(card.tile ?? card.color);
  const band = normalizeColor(card.band ?? card.tile ?? card.color);
  const glyph = normalizeColor(card.glyph ?? '#FFFFFF');
  const icon = card.icon && liveryIconPaths24[card.icon] ? card.icon : 'directions_railway';
  const meta = layoutMeta(card.meta ?? []);
  // 百科车型封面：放在抬手下方、站表上方。只有卡片自带 imageDataUri 时才渲染，
  // 无可靠车型条目时机器人不会传这个字段，卡片保持原样。
  const coverImage = card.imageDataUri || '';
  const hasCover = Boolean(coverImage);
  const coverTop = meta.height > 0 ? meta.endY + 16 : 166;
  const coverHeight = 200;
  const coverCredit =
    hasCover && card.imageCredit
      ? `<text x="680" y="${coverTop + coverHeight + 18}" text-anchor="end" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
          shortText(card.imageCredit, 60),
        )}</text>`
      : '';
  const coverCaption =
    hasCover && card.imageCaption
      ? `<text x="40" y="${coverTop + coverHeight + 18}" font-size="10.5" fill="${colors.textMuted}">车型示意图：${escapeXml(
          shortText(card.imageCaption, 34),
        )}（非本趟实拍）</text>`
      : '';
  const coverBlock = hasCover ? coverHeight + (coverCredit || coverCaption ? 34 : 22) : 0;
  const scheduleStart = (meta.height > 0 ? meta.endY + 26 : 168) + coverBlock;
  const schedule = card.schedule
    ? `<text x="40" y="${scheduleStart}" font-size="17" font-weight="600" fill="${colors.textSecondary}">${escapeXml(
        shortText(card.schedule, 40),
      )}</text>`
    : '';
  const rows = (card.rows ?? []).slice(0, 120);
  const count = rows.length;
  const recent = (card.recentUnits ?? []).slice(0, 10);

  // 站多时分栏：≤24 站 1 栏，≤46 站 2 栏，更多 3 栏。
  const columns = count <= 24 ? 1 : count <= 46 ? 2 : 3;
  const perColumn = count > 0 ? Math.ceil(count / columns) : 0;
  const rowHeight = columns === 1 ? (count <= 16 ? 30 : 27) : columns === 2 ? 24 : 22;
  const nameFont = columns === 1 ? (count <= 16 ? 15 : 14) : columns === 2 ? 11.5 : 10.5;
  const timeFont = columns === 1 ? (count <= 16 ? 14 : 13) : columns === 2 ? 11.5 : 10.5;
  const delayFont = columns === 1 ? 9 : 8.5;
  const columnGap = columns === 1 ? 0 : columns === 2 ? 20 : 16;
  const columnWidth = columns === 1 ? 640 : (640 - columnGap * (columns - 1)) / columns;
  const maxNameChars = columns === 1 ? 9 : columns === 2 ? 8 : 8;
  const top = scheduleStart + (card.schedule ? 42 : 18) + 14;

  // 正晚点状态放在站名后面（固定列，保证同一栏内对齐）。
  const geometry =
    columns === 1
      ? { arrRight: 104, depRight: 180, delayX: 384, railX: 210, nameX: 234, detailRight: 680 }
      : columns === 2
        ? { arrRight: 44, depRight: 92, delayX: 247, railX: 124, nameX: 142, detailRight: 0 }
        : { arrRight: 34, depRight: 70, delayX: 0, railX: 80, nameX: 96, detailRight: 0 };

  const timeline: string[] = [];
  if (columns === 1 && count > 0) {
    timeline.push(
      `<text x="${geometry.arrRight}" y="${top - 10}" text-anchor="end" font-size="9" fill="${colors.textMuted}">到</text>`,
      `<text x="${geometry.depRight}" y="${top - 10}" text-anchor="end" font-size="9" fill="${colors.textMuted}">开</text>`,
    );
  }

  for (let column = 0; column < columns; column += 1) {
    const from = column * perColumn;
    const columnRows = rows.slice(from, Math.min(from + perColumn, count));
    if (columnRows.length === 0) {
      continue;
    }
    const colX = 40 + column * (columnWidth + columnGap);
    const { arrRight, depRight, delayX, railX, nameX, detailRight } = geometry;
    const xOffset = (value: number) => colX + value;
    if (columns > 1) {
      timeline.push(
        `<text x="${colX}" y="${top - 10}" font-size="9" fill="${colors.textMuted}">${from + 1}–${
          from + columnRows.length
        }</text>`,
      );
    }
    if (columnRows.length > 1) {
      timeline.push(
        `<line x1="${xOffset(railX)}" y1="${top}" x2="${xOffset(railX)}" y2="${
          top + (columnRows.length - 1) * rowHeight
        }" stroke="${band}" stroke-width="${columns === 1 ? 3 : 2.4}" stroke-linecap="round"/>`,
      );
    }
    columnRows.forEach((row, index) => {
      const globalIndex = from + index;
      const isFirst = globalIndex === 0;
      const isLast = globalIndex === count - 1;
      const y = top + index * rowHeight;
      const baseline = y + nameFont * 0.35;
      const toneColor =
        row.tone === 'late'
          ? colors.accentRed
          : row.tone === 'early'
            ? colors.primary
            : colors.text;
      const delayColor =
        row.tone === 'late'
          ? colors.accentRed
          : row.tone === 'early'
            ? colors.primary
            : colors.textMuted;
      // 到时 / 发时：优先用显式字段，兼容旧的「到时/发时」合并写法。
      let arrive = row.arrive ?? '';
      let depart = row.depart ?? '';
      if (!arrive && !depart) {
        const parts = (row.time ?? '').split('/');
        if (parts.length === 2) {
          arrive = parts[0];
          depart = parts[1];
        } else if (isFirst) {
          depart = row.time ?? '';
        } else if (isLast) {
          arrive = row.time ?? '';
        } else {
          depart = row.time ?? '';
        }
      }
      // 到、开相同时只显示一次（与后端去重一致，兼容旧数据）。
      if (arrive && depart && arrive === depart) {
        arrive = '';
      }
      const node =
        isFirst || isLast
          ? `<circle cx="${xOffset(railX)}" cy="${y}" r="${columns === 1 ? 5.5 : 4.2}" fill="${band}" stroke="#FFFFFF" stroke-width="1.5"/>`
          : `<circle cx="${xOffset(railX)}" cy="${y}" r="${columns === 1 ? 4.5 : 3.4}" fill="#FFFFFF" stroke="${band}" stroke-width="${columns === 1 ? 2.5 : 2}"/>`;
      const arriveText = arrive
        ? `<text x="${xOffset(arrRight)}" y="${baseline}" text-anchor="end" font-size="${timeFont}" font-weight="700" fill="${toneColor}">${escapeXml(
            shortText(arrive, 6),
          )}</text>`
        : '';
      const departText = depart
        ? `<text x="${xOffset(depRight)}" y="${baseline}" text-anchor="end" font-size="${timeFont}" font-weight="700" fill="${toneColor}">${escapeXml(
            shortText(depart, 6),
          )}</text>`
        : '';
      const delayText =
        columns === 3 ? '' : (row.delay ?? '').replace(/\s+/gu, columns === 2 ? ' ' : ' ');
      const delay =
        columns !== 3 && delayText
          ? `<text x="${xOffset(delayX)}" y="${baseline}" font-size="${delayFont}" font-weight="600" fill="${delayColor}">${escapeXml(
              columns === 1 ? delayText : delayText.replace(/分$/u, ''),
            )}</text>`
          : '';
      const name = `<text x="${xOffset(nameX)}" y="${baseline}" font-size="${nameFont}" font-weight="700" fill="${colors.text}">${escapeXml(
        shortText(row.label, maxNameChars),
      )}</text>`;
      const detail =
        columns === 1 && row.detail
          ? `<text x="${detailRight}" y="${baseline}" text-anchor="end" font-size="10.5" fill="${colors.textMuted}">${escapeXml(
              shortText(row.detail, 26),
            )}</text>`
          : '';
      const separator =
        columns === 1 && !isLast
          ? `<line x1="40" y1="${y + rowHeight / 2 + 6}" x2="680" y2="${y + rowHeight / 2 + 6}" stroke="${colors.borderSubtle}"/>`
          : '';
      timeline.push(node + arriveText + departText + delay + name + detail + separator);
    });
  }

  const timelineBottom =
    count > 0 ? top + (perColumn - 1) * rowHeight + (columns === 1 ? 18 : 12) : top + 20;
  let recentSvg = '';
  let recentHeight = 0;
  if (recent.length > 0) {
    const blockTop = timelineBottom + 22;
    const recentColumns = recent.length > 5 ? 2 : 1;
    const cellWidth = recentColumns === 2 ? 320 : 640;
    const cellHeight = 20;
    recentSvg = [
      `<line x1="40" y1="${blockTop - 12}" x2="680" y2="${blockTop - 12}" stroke="${colors.borderSubtle}"/>`,
      `<text x="40" y="${blockTop + 6}" font-size="12" font-weight="700" fill="${colors.textSecondary}">${escapeXml(
        card.historyTitle || `最近 ${recent.length} 次车底`,
      )}</text>`,
      ...recent.map((item, index) => {
        const col = recentColumns === 2 ? index % 2 : 0;
        const rowIndex = recentColumns === 2 ? Math.floor(index / 2) : index;
        const x = 40 + col * (cellWidth + 8);
        const y = blockTop + 30 + rowIndex * cellHeight;
        return [
          `<text x="${x}" y="${y}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(item.date ?? '')}</text>`,
          `<text x="${x + 48}" y="${y}" font-size="11" font-weight="600" fill="${colors.text}">${escapeXml(
            shortText(item.unit ?? '', 20),
          )}${item.coupling ? '<tspan font-size="9" fill="' + colors.textMuted + '">（重联）</tspan>' : ''}</text>`,
        ].join('');
      }),
    ].join('');
    recentHeight = 30 + Math.ceil(recent.length / recentColumns) * cellHeight + 12;
  }

  const height = Math.max(420, timelineBottom + recentHeight + 120);
  const coverSvg = hasCover
    ? [
        `<defs><clipPath id="train-cover-clip"><rect x="40" y="${coverTop}" width="640" height="${coverHeight}" rx="20"/></clipPath></defs>`,
        `<image x="40" y="${coverTop}" width="640" height="${coverHeight}" href="${coverImage}" preserveAspectRatio="xMidYMid slice" clip-path="url(#train-cover-clip)"/>`,
      ].join('')
    : '';
  const body = [
    `<rect x="40" y="142" width="640" height="4" rx="2" fill="${band}"/>`,
    meta.svg,
    coverSvg,
    coverCaption,
    coverCredit,
    schedule,
    timeline.join(''),
    recentSvg,
  ].join('');
  return buildFrame({
    height,
    color,
    icon: 'train',
    iconTile: { tile, band, glyph, icon },
    title: card.title,
    eyebrow: card.eyebrow || '车次时刻',
    footer: card.footer || '由雨城通生成',
    body,
  });
}

function buildResultCard(card: ResultCard): string {
  const color = normalizeColor(card.color);
  const length = Array.from(card.result).length;
  const fontSize =
    length <= 4 ? 120 : length <= 8 ? 84 : length <= 12 ? 60 : length <= 16 ? 46 : 38;
  const note = card.note ? shortText(card.note, 34) : '';
  const body = [
    `<g transform="translate(40,166)">`,
    `<rect width="640" height="250" rx="20" fill="${color}" fill-opacity="0.065"/>`,
    `<text x="32" y="46" font-size="14" font-weight="600" fill="${colors.textMuted}">${escapeXml(card.resultLabel || '结果')}</text>`,
    `<text x="32" y="170" font-size="${fontSize}" font-weight="700" fill="${color}">${escapeXml(card.result)}</text>`,
    note
      ? `<text x="32" y="214" font-size="17" fill="${colors.textSecondary}">${escapeXml(note)}</text>`
      : '',
    '</g>',
  ].join('');
  return buildFrame({
    height: 540,
    color,
    icon: card.icon,
    title: card.title,
    eyebrow: card.eyebrow,
    footer: card.footer || '由雨城通生成',
    body,
  });
}

function buildWeatherCard(card: WeatherCard): string {
  const theme = resolveWeatherTheme(card);
  const color = theme.color;
  const details = [
    card.current.feels ? `体感 ${card.current.feels}°` : '',
    card.current.humidity ? `湿度 ${card.current.humidity}%` : '',
    card.current.wind,
  ]
    .filter(Boolean)
    .join(' · ');
  // 气温缺失时以前会拼出大号的“--°”，看起来像渲染坏了；这里只在有数字时补度数符号。
  const temperature = card.current.temp.trim();
  const hasTemperature = /[-−－]?\d/u.test(temperature);
  const temperatureText = hasTemperature ? `${temperature}°` : '—';
  const tempSize = !hasTemperature ? 96 : Array.from(temperature).length > 3 ? 90 : 112;
  // 负两位数（如 -15°）比一位数更宽，天气描述跟着温度右移，避免压到大号温度上。
  const summaryX = Math.max(250, Math.round(28 + estimateTextWidth(temperatureText, tempSize) + 8));
  const alerts = (card.alerts ?? []).filter((alert) => alert.title.trim().length > 0);
  // 预警放在当前天气和预报之间；没有预警时保持原卡片高度和位置。
  const alertBlockHeight = alerts.length > 0 ? alerts.length * 52 + 16 : 0;
  const alertStartX = 48;
  const alertStartY = 440;
  const yesterday = card.yesterday;
  const futureDays = card.days.slice(0, 5);
  const forecastDays = yesterday ? [yesterday, ...futureDays] : futureDays;
  // 「今天」在合并后的列里的位置：有昨天时排在第二列。
  const todayIndex = yesterday ? 1 : 0;
  const hasTodayColumn = futureDays.length > 0;
  const forecastLabelY = 438 + alertBlockHeight;
  const forecastTop = 466 + alertBlockHeight;
  // 预报改成横向多列 + 高低温折线：每列从上到下是日期、天气图标、高温、低温、天气文字，
  // 高温 / 低温各自的曲线连接相邻日期，参考小米天气的多日预报。
  const forecastColumns = Math.max(forecastDays.length, 1);
  const columnWidth = 640 / forecastColumns;
  const columnCenters = forecastDays.map((_, index) => 40 + columnWidth * (index + 0.5));
  const temperatures = forecastDays
    .flatMap((day) => [parseForecastTemperature(day.high), parseForecastTemperature(day.low)])
    .filter((value): value is number => value !== null);
  let minTemperature = temperatures.length > 0 ? Math.min(...temperatures) : -5;
  let maxTemperature = temperatures.length > 0 ? Math.max(...temperatures) : 35;
  // 温差太小时撑开到 8°，避免相邻两天的折线被拉成大幅波动。
  if (maxTemperature - minTemperature < 8) {
    const middle = (maxTemperature + minTemperature) / 2;
    minTemperature = middle - 4;
    maxTemperature = middle + 4;
  }
  minTemperature -= 1;
  maxTemperature += 1;
  const plotTop = forecastTop + 96;
  const plotHeight = 108;
  const plotY = (value: number) =>
    plotTop + ((maxTemperature - value) / (maxTemperature - minTemperature)) * plotHeight;
  const highSeries = forecastDays.flatMap((day, index) => {
    const value = parseForecastTemperature(day.high);
    return value === null ? [] : [{ x: columnCenters[index], y: plotY(value), value }];
  });
  const lowSeries = forecastDays.flatMap((day, index) => {
    const value = parseForecastTemperature(day.low);
    return value === null ? [] : [{ x: columnCenters[index], y: plotY(value), value }];
  });
  // 曲线和圆点套温度色标渐变：冷蓝 → 青 → 黄绿 → 琥珀 → 橙 → 红。
  const temperatureGradient =
    forecastDays.length > 1
      ? `<defs><linearGradient id="temperature-scale" gradientUnits="userSpaceOnUse" x1="0" y1="${plotTop}" x2="0" y2="${plotTop + plotHeight}">${temperatureGradientStops(
          minTemperature,
          maxTemperature,
        )
          .map(
            (stop) =>
              `<stop offset="${(stop.offset * 100).toFixed(2)}%" stop-color="${stop.color}"/>`,
          )
          .join('')}</linearGradient></defs>`
      : '';
  const highlightWidth = Math.min(columnWidth - 8, 128);
  const todayHighlight =
    hasTodayColumn && forecastDays.length > 1
      ? `<rect x="${(columnCenters[todayIndex] - highlightWidth / 2).toFixed(1)}" y="${forecastTop + 2}" width="${highlightWidth.toFixed(1)}" height="248" rx="20" fill="${color}" fill-opacity="0.06"/>`
      : '';
  const dayLabels = forecastDays
    .map(
      (day, index) =>
        `<text x="${columnCenters[index].toFixed(1)}" y="${forecastTop + 22}" text-anchor="middle" font-size="14" font-weight="700" fill="${index === todayIndex && hasTodayColumn ? colors.text : yesterday && index === 0 ? colors.textMuted : colors.textSecondary}">${escapeXml(shortText(day.label, 8))}</text>`,
    )
    .join('');
  const dayIcons = forecastDays
    .map((day, index) =>
      renderMaterialIconPath(
        weatherIconName(day.condition),
        columnCenters[index] - 17,
        forecastTop + 34,
        34,
        yesterday && index === 0 ? colors.textMuted : weatherSkyColor(day.condition, 'day'),
      ),
    )
    .join('');
  const seriesList = [highSeries, lowSeries];
  const seriesCasing = seriesList
    .filter((points) => points.length > 1)
    .map(
      (points) =>
        `<path d="${smoothSeriesPath(points)}" fill="none" stroke="#FFFFFF" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join('');
  const seriesPaths = seriesList
    .filter((points) => points.length > 1)
    .map(
      (points) =>
        `<path d="${smoothSeriesPath(points)}" fill="none" stroke="url(#temperature-scale)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join('');
  const seriesDots = seriesList
    .flatMap((points) =>
      points.map(
        (point) =>
          `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.6" fill="${temperatureScaleColor(point.value)}" stroke="#FFFFFF" stroke-width="2"/>`,
      ),
    )
    .join('');
  const temperatureLabels = forecastDays
    .map((day, index) => {
      const high = parseForecastTemperature(day.high);
      const low = parseForecastTemperature(day.low);
      const x = columnCenters[index].toFixed(1);
      const historical = Boolean(yesterday && index === 0);
      return [
        high === null
          ? ''
          : `<text x="${x}" y="${(plotY(high) - 10).toFixed(1)}" text-anchor="middle" font-size="21" font-weight="700" fill="${historical ? colors.textMuted : colors.text}">${escapeXml(formatForecastTemperature(day.high))}</text>`,
        low === null
          ? ''
          : `<text x="${x}" y="${(plotY(low) + 21).toFixed(1)}" text-anchor="middle" font-size="18" font-weight="600" fill="${historical ? colors.textMuted : colors.textSecondary}">${escapeXml(formatForecastTemperature(day.low))}</text>`,
      ].join('');
    })
    .join('');
  const forecastConditions = forecastDays
    .map(
      (day, index) =>
        `<text x="${columnCenters[index].toFixed(1)}" y="${forecastTop + 240}" text-anchor="middle" font-size="12.5" fill="${colors.textMuted}">${escapeXml(shortText(day.condition || '天气未知', 8))}</text>`,
    )
    .join('');
  const singleDay = forecastDays.length === 1 ? forecastDays[0] : null;
  const forecast = singleDay
    ? [
        `<rect x="40" y="${forecastTop}" width="640" height="96" rx="20" fill="${color}" fill-opacity="0.06"/>`,
        `<text x="64" y="${forecastTop + 56}" font-size="22" font-weight="700" fill="${colors.text}">${escapeXml(shortText(singleDay.label, 8))}</text>`,
        renderMaterialIconPath(
          weatherIconName(singleDay.condition),
          152,
          forecastTop + 26,
          44,
          weatherSkyColor(singleDay.condition, 'day'),
        ),
        `<text x="216" y="${forecastTop + 60}" font-size="26" font-weight="700" fill="${colors.text}">${escapeXml(formatForecastTemperature(singleDay.low))} ~ ${escapeXml(formatForecastTemperature(singleDay.high))}</text>`,
        `<text x="640" y="${forecastTop + 58}" text-anchor="end" font-size="18" fill="${colors.textSecondary}">${escapeXml(shortText(singleDay.condition || '天气未知', 10))}</text>`,
      ].join('')
    : forecastDays.length > 1
      ? [
          temperatureGradient,
          todayHighlight,
          dayLabels,
          dayIcons,
          seriesCasing,
          seriesPaths,
          seriesDots,
          temperatureLabels,
          forecastConditions,
        ].join('')
      : `<text x="40" y="${forecastTop + 26}" font-size="16" fill="${colors.textMuted}">暂无预报数据</text>`;
  const forecastBlockHeight = singleDay ? 112 : forecastDays.length > 1 ? 256 : 48;
  const sunText =
    card.sun?.sunrise && card.sun?.sunset
      ? `日出 ${card.sun.sunrise} · 日落 ${card.sun.sunset}`
      : '';
  const alertSvg = alerts
    .map((alert, index) => {
      const levelColor = weatherAlertColor(alert.level);
      const iconName = weatherAlertIconName(alert);
      const meta = [
        alert.issuedAt ? `${alert.issuedAt} 发布` : '',
        alert.level ? `${alert.level}预警` : '气象预警',
      ]
        .filter(Boolean)
        .join(' · ');
      return [
        `<g transform="translate(${alertStartX},${alertStartY + index * 52})" data-alert-icon="${iconName}">`,
        // 不加底色、边框或左侧色条：只保留彩色图标 + 两行文字，避免预警区看起来比正文还重。
        renderMaterialIconPath(iconName, 0, 4, 20, levelColor),
        `<text x="28" y="16" font-size="15" font-weight="700" fill="${levelColor}">${escapeXml(shortText(alert.title, 36))}</text>`,
        `<text x="28" y="35" font-size="12" fill="${colors.textSecondary}">${escapeXml(meta)}</text>`,
        '</g>',
      ].join('');
    })
    .join('');

  const body = [
    `<g transform="translate(40,160)">`,
    `<rect width="640" height="260" rx="22" fill="${color}" fill-opacity="0.09"/>`,
    `<text x="28" y="42" font-size="14" font-weight="600" fill="${colors.textMuted}">现在</text>`,
    `<text x="28" y="170" font-size="${tempSize}" font-weight="700" fill="${hasTemperature ? colors.text : colors.textMuted}">${escapeXml(temperatureText)}</text>`,
    `<text x="${summaryX}" y="122" font-size="30" font-weight="700" fill="${colors.text}">${escapeXml(theme.conditionLabel)}</text>`,
    details
      ? `<text x="${summaryX}" y="164" font-size="16" fill="${colors.textSecondary}">${escapeXml(details)}</text>`
      : '',
    sunText
      ? `<text x="28" y="238" font-size="14" fill="${colors.textSecondary}">${escapeXml(sunText)}</text>`
      : '',
    renderMaterialIconPath(
      weatherIconName(card.current.condition, card.sun?.phase),
      520,
      190,
      104,
      color,
    ),
    card.updated
      ? `<text x="612" y="42" text-anchor="end" font-size="13" fill="${colors.textMuted}">${escapeXml(card.updated)}</text>`
      : '',
    '</g>',
    alertSvg,
    `<text x="40" y="${forecastLabelY}" font-size="13" font-weight="700" letter-spacing="2" fill="${colors.textMuted}">天气预报</text>`,
    forecast,
  ].join('');

  return buildFrame({
    height: forecastTop + forecastBlockHeight + 96,
    color,
    icon: card.sun?.phase === 'night' ? 'partly_cloudy_night' : 'partly_cloudy_day',
    title: `${card.place}天气`,
    eyebrow: `天气${card.region ? ` · ${card.region}` : ''} · ${displayDate(card.date)}`,
    footer: card.footer || '数据来自公开天气服务',
    body,
  });
}

/** 从「-8」「9°」「--」里取数字；没有数字时返回 null，折线会跳过这一天。 */
function parseForecastTemperature(value: string | undefined): number | null {
  const normalized = String(value ?? '').replace(/[−－]/gu, '-');
  const match = /-?\d+(?:\.\d+)?/u.exec(normalized);
  if (!match) {
    return null;
  }
  const number = Number(match[0]);
  return Number.isFinite(number) ? number : null;
}

function formatForecastTemperature(value: string | undefined): string {
  const text = String(value ?? '').trim();
  if (!text) {
    return '--';
  }
  return /°$/u.test(text) ? text : `${text}°`;
}

/** 温度色标：冷蓝 → 青 → 黄绿 → 琥珀 → 橙 → 红。 */
const temperatureScale = [
  { value: -30, color: '#3F4D9E' },
  { value: -20, color: '#3F6FC4' },
  { value: -10, color: '#3B8FD6' },
  { value: 0, color: '#4FB3C4' },
  { value: 10, color: '#8FC46A' },
  { value: 20, color: '#E8B53A' },
  { value: 30, color: '#E37B2E' },
  { value: 40, color: '#D64545' },
] as const;

function temperatureScaleColor(value: number): string {
  if (value <= temperatureScale[0].value) {
    return temperatureScale[0].color;
  }
  for (let index = 1; index < temperatureScale.length; index += 1) {
    const previous = temperatureScale[index - 1];
    const next = temperatureScale[index];
    if (value <= next.value) {
      const ratio = (value - previous.value) / (next.value - previous.value);
      return mixHexColors(previous.color, next.color, ratio);
    }
  }
  return temperatureScale[temperatureScale.length - 1].color;
}

/** 生成温度色标的渐变 stop；offset 0 在高温端（图上方），1 在低温端（图下方）。 */
function temperatureGradientStops(
  minValue: number,
  maxValue: number,
): Array<{ offset: number; color: string }> {
  const stops: Array<{ offset: number; color: string }> = [
    { offset: 0, color: temperatureScaleColor(maxValue) },
    { offset: 1, color: temperatureScaleColor(minValue) },
  ];
  for (const stop of temperatureScale) {
    if (stop.value > minValue && stop.value < maxValue) {
      stops.push({
        offset: (maxValue - stop.value) / (maxValue - minValue),
        color: stop.color,
      });
    }
  }
  return stops.sort((left, right) => left.offset - right.offset);
}

function mixHexColors(from: string, to: string, ratio: number): string {
  const [fromRed, fromGreen, fromBlue] = parseHexColor(from);
  const [toRed, toGreen, toBlue] = parseHexColor(to);
  const channels = [
    fromRed + (toRed - fromRed) * ratio,
    fromGreen + (toGreen - fromGreen) * ratio,
    fromBlue + (toBlue - fromBlue) * ratio,
  ];
  return `#${channels
    .map((channel) => clampChannel(channel).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** Catmull-Rom 转三次贝塞尔：曲线穿过每个温度点，控制点夹在相邻两点之间避免过冲。 */
function smoothSeriesPath(points: Array<{ x: number; y: number }>): string {
  if (points.length < 2) {
    return '';
  }
  const format = (value: number) => value.toFixed(1);
  let path = `M${format(points[0].x)} ${format(points[0].y)}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[index - 1] ?? points[index];
    const current = points[index];
    const next = points[index + 1];
    const following = points[index + 2] ?? next;
    const minY = Math.min(current.y, next.y);
    const maxY = Math.max(current.y, next.y);
    const clampY = (value: number) => Math.min(maxY, Math.max(minY, value));
    const clampX = (value: number) => Math.min(next.x, Math.max(current.x, value));
    const control1X = clampX(current.x + (next.x - previous.x) / 6);
    const control2X = clampX(next.x - (following.x - current.x) / 6);
    const control1Y = clampY(current.y + (next.y - previous.y) / 6);
    const control2Y = clampY(next.y - (following.y - current.y) / 6);
    path += ` C${format(control1X)} ${format(control1Y)},${format(control2X)} ${format(control2Y)},${format(next.x)} ${format(next.y)}`;
  }
  return path;
}

function buildStatsCard(card: StatsCard): string {
  const period = card.days === 1 ? '今天' : `最近 ${card.days} 天`;
  const scope = card.fullMessages ? '群消息' : '互动消息（仅 @机器人 的消息）';
  const metrics = [
    { label: '消息条数', value: card.total, color: colors.primary },
    { label: '参与人数', value: card.uniqueUsers, color: colors.secondary },
    { label: '活跃天数', value: card.activeDays, color: colors.tertiary },
  ];
  const tiles = metrics
    .map((metric, index) => {
      const x = 40 + index * 210;
      return [
        `<g transform="translate(${x},180)">`,
        `<rect width="196" height="160" rx="18" fill="${metric.color}" fill-opacity="0.07"/>`,
        `<text x="24" y="80" font-size="54" font-weight="700" fill="${metric.color}">${metric.value}</text>`,
        `<text x="24" y="120" font-size="14" fill="${colors.textSecondary}">${metric.label}</text>`,
        '</g>',
      ].join('');
    })
    .join('');
  const body = [
    tiles,
    `<text x="40" y="392" font-size="16" fill="${colors.textSecondary}">统计范围：${scope}。</text>`,
    `<text x="40" y="424" font-size="13" fill="${colors.textMuted}">按消息 ID 去重，保留 90 天。</text>`,
  ].join('');

  return buildFrame({
    height: 540,
    color: colors.secondary,
    icon: 'analytics',
    title: '发言统计',
    eyebrow: `群活跃 · ${period} · ${displayDate(card.date)}`,
    footer: card.footer || '数据来自本群消息',
    body,
  });
}

function buildTelegraphCard(card: TelegraphCard): string {
  const color = '#099A09';
  const template = getCardTemplateDataUri('telegram-row.svg');
  const columns = 6;
  const rows = Math.max(1, Math.ceil(card.entries.length / columns));
  const width = 620;
  const scale = width / 204;
  const rowHeight = 44 * scale;
  const startX = 50;
  const startY = 180;
  const rowStep = rowHeight - 12 * scale;
  const rowsSvg = Array.from({ length: rows }, (_, rowIndex) => {
    const rowY = startY + rowIndex * rowStep;
    const chars = Array.from({ length: columns }, (_, columnIndex) => {
      const entry = card.entries[rowIndex * columns + columnIndex];
      if (!entry) {
        return '';
      }
      const x = startX + (6 + 16 + columnIndex * 32) * scale;
      const y = rowY + (6 + 8) * scale;
      return `<text x="${x}" y="${y + 10}" text-anchor="middle" font-size="28" fill="${colors.text}">${escapeXml(entry.char)}</text>`;
    }).join('');
    const codes = Array.from({ length: columns }, (_, columnIndex) => {
      const entry = card.entries[rowIndex * columns + columnIndex];
      if (!entry) {
        return '';
      }
      const x = startX + (6 + 16 + columnIndex * 32) * scale;
      return `<text x="${x}" y="${rowY + (22 + 8) * scale + 5}" text-anchor="middle" font-size="16" fill="${colors.text}">${escapeXml(entry.code)}</text>`;
    }).join('');
    return [
      template
        ? `<image x="${startX}" y="${rowY}" width="${width}" height="${rowHeight}" href="${template}" preserveAspectRatio="none"/>`
        : '',
      chars,
      codes,
    ].join('');
  });
  const height = startY + rows * rowStep + rowHeight + 70;

  return buildFrame({
    height,
    color,
    icon: 'morse',
    title: '中文电码',
    eyebrow: `电报工具 · ${displayDate(card.date)}`,
    footer: card.footer || '码表来自雨城通',
    body: rowsSvg.join(''),
  });
}

function buildGb2312Card(card: Gb2312Card): string {
  const color = '#F36852';
  const template = getCardTemplateDataUri('answer-sheet-row.svg');
  const entries = card.entries.slice(0, 6);
  const sheets = Math.max(1, Math.ceil(entries.length / 3));
  const width = 560;
  const scale = width / 204;
  const sheetHeight = 138 * scale;
  const startX = 80;
  const startY = 180;
  const gap = 16;
  const sheetSvg = Array.from({ length: sheets }, (_, sheetIndex) => {
    const baseY = startY + sheetIndex * (sheetHeight + gap);
    const chars = Array.from({ length: 3 }, (_, group) => {
      const entry = entries[sheetIndex * 3 + group];
      if (!entry) {
        return '';
      }
      const x = startX + (6 + 64 * group + 32.5) * scale;
      const y = baseY + (6 + 8) * scale;
      return `<text x="${x}" y="${y + 9}" text-anchor="middle" font-size="26" fill="${colors.text}">${escapeXml(entry.char)}</text>`;
    }).join('');
    const codeDigits = Array.from({ length: 3 }, (_, group) => {
      const entry = entries[sheetIndex * 3 + group];
      if (!entry) {
        return '';
      }
      const digits = [
        Math.floor(entry.area / 10),
        entry.area % 10,
        Math.floor(entry.position / 10),
        entry.position % 10,
      ];
      return digits
        .map((digit, column) => {
          const x = startX + (6 + 16 * (group * 4 + column) + 8) * scale;
          const y = baseY + (22 + 8) * scale + 4;
          return `<text x="${x}" y="${y}" text-anchor="middle" font-size="20" fill="${colors.text}">${digit}</text>`;
        })
        .join('');
    }).join('');
    const marks = Array.from({ length: 3 }, (_, group) => {
      const entry = entries[sheetIndex * 3 + group];
      if (!entry) {
        return '';
      }
      const digits = [
        Math.floor(entry.area / 10),
        entry.area % 10,
        Math.floor(entry.position / 10),
        entry.position % 10,
      ];
      return digits
        .map((digit, column) => {
          // 底图按 0-9 自上而下排列：第 0 行是 0，第 9 行是 9；
          // 气泡中心在设计稿里从 y=45.1 开始、每行 9，而不是从表格线 y=38 起算。
          const x = startX + (6 + 16 * (group * 4 + column) + 7.6) * scale;
          const rowIndex = digit;
          const y = baseY + (45.1 + rowIndex * 9) * scale;
          return `<rect x="${x - 5 * scale}" y="${y - 1.6 * scale}" width="${10 * scale}" height="${3.2 * scale}" rx="1" fill="#111817"/>`;
        })
        .join('');
    }).join('');
    return [
      template
        ? `<image x="${startX}" y="${baseY}" width="${width}" height="${sheetHeight}" href="${template}" preserveAspectRatio="none"/>`
        : '',
      chars,
      codeDigits,
      marks,
    ].join('');
  });
  const height = startY + sheets * (sheetHeight + gap) + 90;
  const body = [
    sheetSvg.join(''),
    card.entries.length > 6
      ? `<text x="680" y="${height - 84}" text-anchor="end" font-size="12" fill="${color}">仅显示前 6 个</text>`
      : '',
  ].join('');

  return buildFrame({
    height,
    color,
    icon: 'assignment',
    title: 'GB2312 区位码',
    eyebrow: `答题卡 · ${displayDate(card.date)}`,
    footer: card.footer || '码表来自雨城通',
    body,
  });
}

function buildFortuneCard(card: FortuneCard): string {
  const tone = fortuneTone(card.score);
  const centerX = 200;
  const centerY = 310;
  const radius = 92;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - card.score / 100);
  const lines = wrapPlainText(card.text, 12, 8);
  const body = [
    `<g transform="translate(${centerX},${centerY}) rotate(-90)">`,
    `<circle r="${radius}" fill="none" stroke="${colors.surfaceMuted}" stroke-width="16"/>`,
    `<circle r="${radius}" fill="none" stroke="${tone.color}" stroke-width="16" stroke-linecap="round" stroke-dasharray="${circumference}" stroke-dashoffset="${dashOffset}"/>`,
    '</g>',
    `<text x="${centerX}" y="${centerY + 34}" text-anchor="middle" font-size="84" font-weight="700" fill="${tone.color}">${card.score}</text>`,
    `<text x="${centerX}" y="${centerY + 70}" text-anchor="middle" font-size="18" fill="${colors.textMuted}">/ 100</text>`,
    `<text x="${centerX}" y="${centerY + 130}" text-anchor="middle" font-size="18" font-weight="700" fill="${tone.color}">${tone.label}</text>`,
    `<g transform="translate(340,190)">`,
    `<rect width="320" height="280" rx="20" fill="${tone.color}" fill-opacity="0.08"/>`,
    `<text x="24" y="38" font-size="14" font-weight="600" fill="${colors.textMuted}">签文</text>`,
    ...lines.map(
      (line, index) =>
        `<text x="24" y="${78 + index * 32}" font-size="22" fill="${colors.textSecondary}">${escapeXml(line)}</text>`,
    ),
    renderFortuneSticker(card.text, lines.length),
    '</g>',
    `<text x="40" y="520" font-size="14" fill="${colors.textMuted}">${card.reset ? '已重抽，今日结果已更新。' : '今日结果固定，可发送「重置运势」重抽。'}</text>`,
  ].join('');

  return buildFrame({
    height: 620,
    color: tone.color,
    icon: 'auto_awesome',
    title: '今日运势',
    eyebrow: `${card.name} · ${displayDate(card.date)}`,
    footer: card.footer || '仅供娱乐',
    body,
  });
}

/**
 * 签文区右下的手绘插图。
 *
 * 插图随正文行数收缩，始终贴着面板右下角，和左上角的「签文」标题形成对角构图；
 * 正文长到剩余高度不足 64px 时干脆不画，宁可留白也不压字。
 */
function renderFortuneSticker(text: string, lineCount: number): string {
  const fileName = resolveFortuneStickerFile(text);
  const href = fileName ? getFortuneStickerDataUri(fileName) : null;
  if (!href) {
    return '';
  }
  const textBottom = 78 + Math.max(0, lineCount - 1) * 32 + 10;
  const size = Math.min(168, 280 - 16 - (textBottom + 8));
  if (size < 64) {
    return '';
  }
  return `<image x="${320 - 20 - size}" y="${280 - 16 - size}" width="${size}" height="${size}" href="${href}"/>`;
}

function buildPoiCard(card: PoiCard): string {
  const color = normalizeSignageColor(card.color) ?? colors.secondary;
  const cover = card.imageDataUri ?? getCardTemplateDataUri('poi-placeholder.svg');
  const hasImage = Boolean(cover);
  const description = card.description || '在雨城通地图上发现的一个地点。';
  const lines = wrapPlainText(description, 30, 3);
  const contentY = hasImage ? 410 : 180;
  const height = hasImage ? 790 : 650;
  const coordinates = card.coordinates ? `X ${card.coordinates[0]} · Z ${card.coordinates[1]}` : '';
  const qrY = height - 190;
  const body = [
    hasImage
      ? [
          `<defs><clipPath id="poi-cover-clip"><rect x="40" y="160" width="640" height="220" rx="20"/></clipPath></defs>`,
          `<image x="40" y="160" width="640" height="220" href="${cover}" preserveAspectRatio="xMidYMid slice" clip-path="url(#poi-cover-clip)"/>`,
        ].join('')
      : '',
    `<g transform="translate(40,${contentY})">`,
    `<text x="0" y="0" font-size="13" font-weight="700" letter-spacing="2" fill="${color}">${escapeXml(card.category || '地点')}</text>`,
    ...lines.map(
      (line, index) =>
        `<text x="0" y="${38 + index * 28}" font-size="18" fill="${colors.textSecondary}">${escapeXml(line)}</text>`,
    ),
    card.address
      ? `<text x="0" y="148" font-size="14" fill="${colors.textMuted}">地址：${escapeXml(shortText(card.address, 36))}</text>`
      : '',
    card.openingHours
      ? `<text x="0" y="176" font-size="14" fill="${colors.textMuted}">营业：${escapeXml(shortText(card.openingHours, 32))}</text>`
      : '',
    coordinates
      ? `<text x="0" y="204" font-size="14" fill="${colors.textMuted}">坐标：${escapeXml(coordinates)}</text>`
      : '',
    '</g>',
    card.qrDataUrl
      ? `<image x="600" y="${qrY}" width="72" height="72" href="${card.qrDataUrl}"/>`
      : `<rect x="600" y="${qrY}" width="72" height="72" rx="4" fill="${colors.surfaceMuted}" stroke="${colors.borderSubtle}"/>`,
    `<text x="40" y="${qrY + 36}" font-size="14" fill="${colors.textSecondary}">扫码在雨城通地图查看</text>`,
    `<text x="40" y="${qrY + 60}" font-size="12" fill="${colors.textMuted}">${escapeXml(shortText(card.shareUrl, 64))}</text>`,
  ].join('');

  return buildFrame({
    height,
    color,
    icon: 'explore',
    iconDataUri: card.iconDataUri,
    title: shortText(card.label, 18),
    eyebrow: `随机地点 · ${displayDate(card.date)}`,
    footer: card.footer || '在雨城通地图查看',
    body,
  });
}

function buildSignageCard(card: SignageCard): string {
  const color = normalizeSignageColor(card.color) ?? colors.primary;
  const icon = card.icon || 'explore';
  const maxWidth = 640;
  const maxHeight = 480;
  const sourceWidth = card.imageWidthPx && card.imageWidthPx > 0 ? card.imageWidthPx : 640;
  const sourceHeight = card.imageHeightPx && card.imageHeightPx > 0 ? card.imageHeightPx : 480;
  const scale = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight);
  const imageWidth = Math.max(1, Math.round(sourceWidth * scale));
  const imageHeight = Math.max(1, Math.round(sourceHeight * scale));
  const imageX = Math.round((720 - imageWidth) / 2);
  const imageTop = 160;
  const infoY = imageTop + imageHeight + 44;
  const meta = (card.meta ?? []).slice(0, 4);
  const qrY = infoY + 56 + meta.length * 20 + 24;
  const height = qrY + 180;
  const image = card.imageDataUri?.startsWith('data:image/')
    ? `<image x="${imageX}" y="${imageTop}" width="${imageWidth}" height="${imageHeight}" href="${card.imageDataUri}" preserveAspectRatio="none"/>`
    : [
        `<rect x="${imageX}" y="${imageTop}" width="${imageWidth}" height="${imageHeight}" rx="12" fill="${colors.surfaceMuted}"/>`,
        `<text x="360" y="${imageTop + imageHeight / 2}" text-anchor="middle" font-size="16" fill="${colors.textMuted}">牌面图片不可用</text>`,
      ].join('');
  const body = [
    image,
    `<text x="40" y="${infoY}" font-size="30" font-weight="700" fill="${colors.text}">${escapeXml(shortText(card.headline || '随机物料', 20))}</text>`,
    card.subline
      ? `<text x="40" y="${infoY + 28}" font-size="15" fill="${colors.textMuted}">${escapeXml(shortText(card.subline, 40))}</text>`
      : '',
    ...meta.map(
      (line, index) =>
        `<text x="40" y="${infoY + 56 + index * 20}" font-size="13" fill="${colors.textSecondary}">${escapeXml(shortText(line, 48))}</text>`,
    ),
    card.qrDataUrl?.startsWith('data:image/')
      ? `<image x="600" y="${qrY}" width="72" height="72" href="${card.qrDataUrl}"/>`
      : `<rect x="600" y="${qrY}" width="72" height="72" rx="4" fill="${colors.surfaceMuted}" stroke="${colors.borderSubtle}"/>`,
    `<text x="40" y="${qrY + 36}" font-size="14" fill="${colors.textSecondary}">扫码在雨城通继续编辑（30 天内）</text>`,
    card.shareUrl
      ? `<text x="40" y="${qrY + 60}" font-size="12" fill="${colors.textMuted}">${escapeXml(shortText(card.shareUrl, 64))}</text>`
      : '',
  ].join('');

  return buildFrame({
    height,
    color,
    icon,
    title: shortText(card.title || '随机物料', 18),
    eyebrow: shortText(card.eyebrow || `城市物料 · ${displayDate(card.date)}`, 40),
    footer: card.footer || '雨城通 · 随机生成，非正式物料',
    body,
  });
}

function normalizeSignageColor(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text : undefined;
}

function buildDiceCard(card: DiceCard): string {
  const color = '#168F78';
  const diceSize = card.rolls.length === 1 ? 160 : card.rolls.length <= 3 ? 108 : 84;
  const gap = 16;
  const perRow = 5;
  const columns = Math.min(perRow, Math.max(1, card.rolls.length));
  const gridWidth = columns * diceSize + (columns - 1) * gap;
  const startX = 40 + (640 - gridWidth) / 2;
  const rows = Math.max(1, Math.ceil(card.rolls.length / perRow));
  const gridTop = 180;
  const gridHeight = rows * diceSize + (rows - 1) * gap;
  const totalY = gridTop + gridHeight + 54;
  const height = Math.max(560, totalY + 180);
  const bonusText =
    card.bonus === 0 ? '' : card.bonus > 0 ? ` + ${card.bonus}` : ` - ${Math.abs(card.bonus)}`;
  const dice = card.rolls
    .map((roll, index) =>
      renderDiceFace({
        roll,
        sides: card.sides,
        x: startX + (index % perRow) * (diceSize + gap),
        y: gridTop + Math.floor(index / perRow) * (diceSize + gap),
        size: diceSize,
        color,
      }),
    )
    .join('');

  const body = [
    dice,
    `<text x="40" y="${totalY}" font-size="14" font-weight="700" letter-spacing="2" fill="${colors.textMuted}">合计</text>`,
    `<text x="40" y="${totalY + 58}" font-size="56" font-weight="700" fill="${color}">${card.total}</text>`,
    `<text x="${card.total >= 100 ? 184 : 150}" y="${totalY + 58}" font-size="20" fill="${colors.textSecondary}">点</text>`,
    `<text x="40" y="${totalY + 88}" font-size="14" fill="${colors.textMuted}">${escapeXml(
      card.rolls.join(' + ') + bonusText,
    )}</text>`,
  ].join('');

  return buildFrame({
    height,
    color,
    icon: 'casino',
    title: '掷骰子',
    eyebrow: `${card.count}d${card.sides}${bonusText} · ${displayDate(card.date)}`,
    footer: card.footer || '由本机随机生成',
    body,
  });
}

function renderDiceFace(input: {
  roll: number;
  sides: number;
  x: number;
  y: number;
  size: number;
  color: string;
}): string {
  const { roll, sides, x, y, size, color } = input;
  const center = size / 2;
  const low = size * 0.26;
  const high = size * 0.74;
  const pips: Record<number, Array<[number, number]>> = {
    1: [[center, center]],
    2: [
      [low, low],
      [high, high],
    ],
    3: [
      [low, low],
      [center, center],
      [high, high],
    ],
    4: [
      [low, low],
      [high, low],
      [low, high],
      [high, high],
    ],
    5: [
      [low, low],
      [high, low],
      [center, center],
      [low, high],
      [high, high],
    ],
    6: [
      [low, low],
      [high, low],
      [low, center],
      [high, center],
      [low, high],
      [high, high],
    ],
  };
  const polygon = diceFacePolygon(sides, size);
  const faces =
    sides === 6 && pips[roll]
      ? pips[roll]
          .map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="${size * 0.075}" fill="${color}"/>`)
          .join('')
      : `<text x="${center}" y="${center + size * 0.12}" text-anchor="middle" font-size="${size * (roll >= 10 ? 0.29 : 0.36)}" font-weight="700" fill="${color}">${roll}</text>`;

  const shape = polygon
    ? `<path d="${roundedPolygonPath(polygon, size * (sides === 20 ? 0.08 : sides === 12 ? 0.11 : 0.14))}" fill="${color}" fill-opacity="0.08" stroke="${color}" stroke-opacity="0.24"/>`
    : `<rect width="${size}" height="${size}" rx="${size * 0.22}" fill="${color}" fill-opacity="0.07" stroke="${color}" stroke-opacity="0.2"/>`;

  return [`<g transform="translate(${x},${y})">`, shape, faces, '</g>'].join('');
}

/** 常见桌面骰子的轮廓：D4 三角、D6 方形、D8 菱形、D10 风筝形、D12 五边形、D20 六边形。 */
function diceFacePolygon(sides: number, size: number): Array<[number, number]> | null {
  const center = size / 2;
  const radius = size * 0.46;
  if (sides === 4) {
    return [
      [center, size * 0.13],
      [size * 0.07, size * 0.875],
      [size * 0.93, size * 0.875],
    ];
  }
  if (sides === 8) {
    return [
      [center, size * 0.04],
      [size * 0.96, center],
      [center, size * 0.96],
      [size * 0.04, center],
    ];
  }
  if (sides === 10) {
    return [
      [center, size * 0.03],
      [size * 0.94, size * 0.42],
      [center, size * 0.97],
      [size * 0.06, size * 0.42],
    ];
  }
  if (sides === 12) {
    return Array.from({ length: 5 }, (_, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / 5;
      return [center + Math.cos(angle) * radius, center + Math.sin(angle) * radius];
    });
  }
  if (sides === 20) {
    return Array.from({ length: 6 }, (_, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / 6;
      return [center + Math.cos(angle) * radius, center + Math.sin(angle) * radius];
    });
  }
  return null;
}

/** 给多边形顶点做二次贝塞尔圆角，避免三角/菱形/五边形显得太尖。 */
function roundedPolygonPath(points: Array<[number, number]>, radius: number): string {
  if (points.length < 3) {
    return '';
  }
  const parts: string[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const previous = points[(index - 1 + points.length) % points.length]!;
    const next = points[(index + 1) % points.length]!;
    const start = pointTowards(current, previous, radius);
    const end = pointTowards(current, next, radius);
    parts.push(
      `${index === 0 ? 'M' : 'L'} ${start[0].toFixed(2)} ${start[1].toFixed(2)}`,
      `Q ${current[0].toFixed(2)} ${current[1].toFixed(2)} ${end[0].toFixed(2)} ${end[1].toFixed(2)}`,
    );
  }
  return `${parts.join(' ')} Z`;
}

function pointTowards(
  from: [number, number],
  to: [number, number],
  radius: number,
): [number, number] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) {
    return from;
  }
  const distance = Math.min(radius, length / 2);
  return [from[0] + (dx / length) * distance, from[1] + (dy / length) * distance];
}

function buildCoupletCard(card: CoupletCard): string {
  const color = '#C64255';
  const upperChars = Array.from(card.upper).slice(0, 12);
  const lowerChars = Array.from(card.lower).slice(0, 12);
  const charCount = Math.max(1, upperChars.length, lowerChars.length);
  const fontSize = 44;
  const lineHeight = 52;
  const verticalPadding = 72;
  const stripWidth = 150;
  const stripHeight = (charCount - 1) * lineHeight + fontSize + verticalPadding * 2;
  const startY = card.horizontal ? 290 : 210;
  const height = startY + stripHeight + 100;
  const upperX = 180;
  const lowerX = 390;

  const strip = (x: number, chars: string[]) => {
    const blockHeight = Math.max(0, chars.length - 1) * lineHeight + fontSize;
    const top = (stripHeight - blockHeight) / 2;
    const firstBaseline = top + fontSize * 0.8;
    return [
      `<g transform="translate(${x},${startY})">`,
      `<rect width="${stripWidth}" height="${stripHeight}" rx="8" fill="${color}" fill-opacity="0.38"/>`,
      chars
        .map(
          (char, index) =>
            `<text x="${stripWidth / 2}" y="${firstBaseline + index * lineHeight}" text-anchor="middle" font-size="${fontSize}" font-weight="700" fill="#1D1714">${escapeXml(char)}</text>`,
        )
        .join(''),
      '</g>',
    ].join('');
  };

  const verticalLabel = (x: number, text: string) => {
    const centerY = startY + stripHeight / 2;
    return Array.from(text)
      .map(
        (char, index) =>
          `<text x="${x}" y="${centerY - 10 + index * 20}" text-anchor="middle" font-size="13" font-weight="600" fill="${color}">${char}</text>`,
      )
      .join('');
  };

  const horizontal = card.horizontal
    ? [
        `<g transform="translate(210,184)">`,
        `<rect width="300" height="58" rx="8" fill="${color}" fill-opacity="0.38"/>`,
        `<text x="150" y="39" text-anchor="middle" font-size="30" font-weight="700" fill="#1D1714">${escapeXml(card.horizontal)}</text>`,
        '</g>',
      ].join('')
    : '';

  return buildFrame({
    height,
    color,
    icon: 'edit_note',
    title: '对对联',
    eyebrow: `本地指令 · ${displayDate(card.date)}`,
    footer: card.footer || '由模型生成',
    body: [
      horizontal,
      verticalLabel(upperX - 30, '上联'),
      verticalLabel(lowerX + stripWidth + 30, '下联'),
      strip(upperX, upperChars),
      strip(lowerX, lowerChars),
    ].join(''),
  });
}

function buildFrame(input: {
  height: number;
  color: string;
  icon: string;
  /** 车次卡等自定义车头图标块：底色 + 底部色带 + 图标颜色 + 24 单位图标名。 */
  iconTile?: { tile: string; band: string; glyph: string; icon: string };
  /** 有 POI 自己的图标时替代 Material Symbol。 */
  iconDataUri?: string;
  title: string;
  eyebrow: string;
  footer: string;
  body: string;
}): string {
  const fullHeight = input.height + 28;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${fullHeight}" viewBox="0 0 720 ${fullHeight}">`,
    '<defs>',
    `<linearGradient id="share-tint" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${input.color}" stop-opacity="0.14"/>
      <stop offset="55%" stop-color="${input.color}" stop-opacity="0"/>
      <stop offset="100%" stop-color="${input.color}" stop-opacity="0.035"/>
    </linearGradient>`,
    '</defs>',
    `<rect width="720" height="${fullHeight}" fill="${colors.surfacePanel}"/>`,
    `<rect width="720" height="${fullHeight}" fill="url(#share-tint)"/>`,
    `<rect x="0.5" y="0.5" width="719" height="${fullHeight - 1}" fill="none" stroke="${colors.borderSubtle}"/>`,
    `<g font-family="${fontFamily}">`,
    renderHeader({
      icon: input.icon,
      iconTile: input.iconTile,
      iconDataUri: input.iconDataUri,
      title: input.title,
      eyebrow: input.eyebrow,
      color: input.color,
    }),
    input.body,
    renderFooter(input.footer, fullHeight),
    '</g>',
    '</svg>',
  ].join('');
}

export function renderQqBotCardPng(card: QqBotCard): Buffer {
  const fontFiles = resolveCardFontFiles();
  return new Resvg(buildQqBotCardSvg(card), {
    font: {
      fontFiles,
      // 卡片正文只用 HarmonyOS Sans SC：显式字体已加载时不再扫描系统字体。
      // resvg 在 Windows 上扫描系统字体每次约 0.5–1 秒，机器人每张卡片都会被拖慢。
      loadSystemFonts: fontFiles.length === 0,
      defaultFontFamily: fontFiles.length > 0 ? 'HarmonyOS Sans SC' : 'Microsoft YaHei',
      sansSerifFamily: fontFiles.length > 0 ? 'HarmonyOS Sans SC' : 'Microsoft YaHei',
    },
  })
    .render()
    .asPng();
}

interface CardView {
  icon: string;
  title: string;
  eyebrow: string;
  color: string;
  iconTile?: LiveryIconTile;
  meta: string[];
  description: string[];
  rows: Array<{ label: string; detail?: string; value: string }>;
  footer: string;
}

function toView(card: QqBotCard): CardView {
  switch (card.type) {
    case 'signin': {
      const tone = card.already ? colors.accentGray : colors.primary;
      return {
        icon: 'event_available',
        title: card.already ? '今日已签到' : '签到成功',
        eyebrow: `${card.name} · 群签到 · ${displayDate(card.date)}`,
        color: tone,
        meta: [`累计 ${card.total} 次`, `连续 ${card.streak} 天`],
        description: [card.already ? '今天已经签过了，明天再来。' : '签到成功，今天也来冒个泡。'],
        rows: [],
        footer: card.footer || '每天 00:00 重置',
      };
    }
    case 'signin-board':
      return {
        icon: 'leaderboard',
        title: '本群签到榜',
        eyebrow: `群签到 · ${displayDate(card.date)}`,
        color: colors.primary,
        meta: [],
        description: card.rows.length === 0 ? ['本群还没有签到记录。'] : [],
        rows: card.rows.map((row) => ({
          label: row.name,
          detail: `连续 ${row.streak} 天`,
          value: `${row.total} 次`,
        })),
        footer: card.footer || '数据来自本群签到',
      };
    case 'stats': {
      const period = card.days === 1 ? '今天' : `最近 ${card.days} 天`;
      const scope = card.fullMessages ? '群消息' : '互动消息（仅 @机器人 的消息）';
      return {
        icon: 'analytics',
        title: '发言统计',
        eyebrow: `群活跃 · ${period} · ${displayDate(card.date)}`,
        color: colors.secondary,
        meta: [`${card.total} 条`, `${card.uniqueUsers} 人`, `${card.activeDays} 天`],
        description: [`统计范围：${scope}。`],
        rows: [],
        footer: card.footer || '数据来自本群消息',
      };
    }
    case 'board': {
      const period = card.days === 1 ? '今天' : `最近 ${card.days} 天`;
      return {
        icon: 'leaderboard',
        title: '发言榜',
        eyebrow: `群活跃 · ${period} · ${displayDate(card.date)}`,
        color: colors.tertiary,
        meta: [],
        description: card.fullMessages ? [] : ['统计范围：仅 @机器人 的消息。'],
        rows: card.rows.map((row) => ({
          label: row.name,
          value: `${row.count} 条`,
        })),
        footer: card.footer || '数据来自本群消息',
      };
    }
    case 'fortune': {
      const tone = fortuneTone(card.score);
      return {
        icon: 'auto_awesome',
        title: '今日运势',
        eyebrow: `${card.name} · ${displayDate(card.date)}`,
        color: tone.color,
        meta: [`${card.score}/100`, tone.label],
        description: [
          card.text,
          card.reset ? '已重抽，今日结果已更新。' : '今日结果固定，可发送「重置运势」重抽。',
        ],
        rows: [],
        footer: card.footer || '仅供娱乐',
      };
    }
    case 'action':
      return {
        icon: card.icon,
        title: card.title,
        eyebrow: card.eyebrow || '本地指令',
        color: normalizeColor(card.color),
        iconTile: card.iconTile,
        meta: card.meta ?? [],
        description: card.description ?? [],
        rows: card.rows ?? [],
        footer: card.footer || '由雨城通生成',
      };
    default:
      return {
        icon: 'forum',
        title: '雨城通',
        eyebrow: 'QQ 群互动',
        color: colors.primary,
        meta: [],
        description: [],
        rows: [],
        footer: '雨城通 · 问一问',
      };
  }
}

function renderHeader(header: {
  icon: string;
  iconTile?: { tile: string; band: string; glyph: string; icon: string };
  iconDataUri?: string;
  title: string;
  eyebrow: string;
  color: string;
  /** 标题图标块的填充（可以是渐变 url），缺省用 color。 */
  blockFill?: string;
}): string {
  const iconBlock = header.iconTile
    ? renderLiveryIconTile({ x: 40, y: 40, size: 88, ...header.iconTile })
    : [
        `<rect x="40" y="40" width="88" height="88" rx="14" fill="${header.blockFill ?? header.color}"/>`,
        header.iconDataUri?.startsWith('data:image/')
          ? `<rect x="50" y="50" width="68" height="68" rx="16" fill="#FFFFFF" fill-opacity="0.94"/>
             <image x="58" y="58" width="52" height="52" href="${header.iconDataUri}" preserveAspectRatio="xMidYMid meet"/>`
          : renderMaterialIcon(header.icon, 40, 40, 88),
      ].join('');
  return [
    iconBlock,
    `<text x="152" y="78" font-size="34" font-weight="700" fill="${colors.text}">${escapeXml(clipTextToWidth(header.title, 528, 34))}</text>`,
    `<text x="152" y="108" font-size="14" font-weight="600" fill="${colors.textMuted}">${escapeXml(clipTextKeepingTail(header.eyebrow, 528, 14))}</text>`,
  ].join('');
}

/** 车头图标块：圆角车身底色 + 底部涂装色带 + 24 单位车头图标。 */
function renderLiveryIconTile(input: {
  x: number;
  y: number;
  size: number;
  tile: string;
  band: string;
  glyph: string;
  icon: string;
}): string {
  // 底部色带收细，让圆角把色带两端带出弧度；半径略放大，车身块更接近 App 图标。
  const bandHeight = Math.max(7, Math.round(input.size * 0.09));
  const radius = Math.round(input.size * 0.18);
  const iconSize = Math.round(input.size * 0.54);
  const iconX = input.x + (input.size - iconSize) / 2;
  const iconY = input.y + (input.size - bandHeight - iconSize) / 2 + 2;
  const path = liveryIconPaths24[input.icon] ?? liveryIconPaths24.directions_railway;
  const scale = iconSize / 24;
  // 智能动车组的金色车头用竖向「浅金 → 金 → 深金」渐变，做出一点金属光泽。
  const goldSheen = input.glyph.toLowerCase() === '#d4af37';
  const glyphFill = goldSheen ? 'url(#livery-gold)' : input.glyph;
  return [
    `<defs><clipPath id="livery-tile-clip"><rect x="${input.x}" y="${input.y}" width="${input.size}" height="${input.size}" rx="${radius}"/></clipPath>${
      goldSheen
        ? '<linearGradient id="livery-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#F0D77E"/><stop offset="55%" stop-color="#D4AF37"/><stop offset="100%" stop-color="#B3861C"/></linearGradient>'
        : ''
    }</defs>`,
    `<rect x="${input.x}" y="${input.y}" width="${input.size}" height="${input.size}" rx="${radius}" fill="${input.tile}"/>`,
    `<rect x="${input.x}" y="${input.y + input.size - bandHeight}" width="${input.size}" height="${bandHeight}" fill="${input.band}" clip-path="url(#livery-tile-clip)"/>`,
    `<g transform="translate(${iconX.toFixed(1)},${iconY.toFixed(1)}) scale(${scale.toFixed(4)})"><path d="${path}" fill="${glyphFill}"/></g>`,
  ].join('');
}

/** 按底色亮度选图标块上的文字颜色。 */
function contrastTextFor(value: string): string {
  const [red, green, blue] = parseHexColor(value);
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.62 ? '#111817' : '#FFFFFF';
}

function renderMaterialIcon(name: string, tileX: number, tileY: number, tileSize: number): string {
  if (name === 'morse') {
    return renderMorseIcon(tileX, tileY, tileSize);
  }
  const iconSize = 52;
  const left = tileX + (tileSize - iconSize) / 2;
  const top = tileY + (tileSize - iconSize) / 2;
  return renderMaterialIconPath(name, left, top, iconSize, '#FFFFFF');
}

function renderMorseIcon(tileX: number, tileY: number, tileSize: number): string {
  const centerX = tileX + tileSize / 2;
  const centerY = tileY + tileSize / 2;
  const left = centerX - 34;
  return [
    `<g fill="#FFFFFF">`,
    `<circle cx="${left}" cy="${centerY}" r="4"/>`,
    `<rect x="${left + 12}" y="${centerY - 3}" width="18" height="6" rx="3"/>`,
    `<circle cx="${left + 40}" cy="${centerY}" r="4"/>`,
    `<rect x="${left + 52}" y="${centerY - 3}" width="16" height="6" rx="3"/>`,
    `</g>`,
  ].join('');
}

function renderMaterialIconPath(
  name: string,
  x: number,
  y: number,
  size: number,
  fill: string,
): string {
  const path = materialIconPaths[name] ?? materialIconPaths.forum;
  return `<g transform="translate(${x},${y}) scale(${size / 960}) translate(0,960)"><path d="${path}" fill="${fill}"/></g>`;
}

function renderRow(input: {
  y: number;
  rank: number;
  label: string;
  detail?: string;
  value: string;
  color: string;
}): string {
  return [
    `<circle cx="58" cy="${input.y}" r="18" fill="${input.color}"/>`,
    `<text x="58" y="${input.y + 6}" text-anchor="middle" font-size="14" font-weight="700" fill="#FFFFFF">${input.rank}</text>`,
    `<text x="96" y="${input.y + 4}" font-size="21" font-weight="700" fill="${colors.text}">${escapeXml(shortText(input.label, 16))}</text>`,
    input.detail
      ? `<text x="96" y="${input.y + 26}" font-size="13" fill="${colors.textMuted}">${escapeXml(shortText(input.detail, 24))}</text>`
      : '',
    `<text x="664" y="${input.y + 6}" text-anchor="end" font-size="21" font-weight="700" fill="${input.color}">${escapeXml(shortText(input.value, 16))}</text>`,
    `<line x1="96" y1="${input.y + 42}" x2="664" y2="${input.y + 42}" stroke="${colors.borderSubtle}" stroke-width="1"/>`,
  ].join('');
}

function renderFooter(footer: string, height: number): string {
  const [source, sender, sentAt] = footer.split('｜').map((part) => part.trim());
  const wordmark = getWordmarkDataUri();
  const meta = sender ? `发送人：${sender}${sentAt ? ` · ${sentAt}` : ''}` : '雨城通 · 问一问';
  // 右侧要给左侧字标留出位置；昵称再长也不能把发送时间挤掉。
  const metaMaxWidth = wordmark ? 456 : 592;
  return [
    `<line x1="40" y1="${height - 104}" x2="680" y2="${height - 104}" stroke="${colors.borderSubtle}" stroke-width="1"/>`,
    wordmark
      ? `<image x="40" y="${height - 94}" width="160" height="34" href="${wordmark}" preserveAspectRatio="xMinYMid meet"/>`
      : renderBrandLogo(40, height - 86, 30),
    wordmark
      ? ''
      : `<text x="78" y="${height - 72}" font-size="15" font-weight="700" fill="${colors.text}">雨城通</text>
         <text x="78" y="${height - 48}" font-size="12" fill="${colors.textMuted}">${escapeXml(clipTextKeepingTail(meta, 592, 12))}</text>`,
    `<text x="680" y="${height - 76}" text-anchor="end" font-size="16" fill="${colors.textSecondary}">${escapeXml(shortText(source || '雨城通 · 问一问', 30))}</text>`,
    `<text x="680" y="${height - 52}" text-anchor="end" font-size="14" fill="${colors.textMuted}">${escapeXml(clipTextKeepingTail(meta, metaMaxWidth, 14))}</text>`,
  ].join('');
}

let wordmarkDataUri: string | null | undefined;

function getWordmarkDataUri(): string | null {
  if (wordmarkDataUri !== undefined) {
    return wordmarkDataUri;
  }
  const configuredDir = process.env.QQ_BOT_CARD_ASSET_DIR?.trim();
  const candidates = [
    ...(configuredDir ? [resolve(configuredDir, 'icons', 'qq-bot-wordmark.svg')] : []),
    resolve(process.cwd(), 'assets', 'icons', 'qq-bot-wordmark.svg'),
    resolve(process.cwd(), 'public', 'icons', 'qq-bot-wordmark.svg'),
    resolve(process.cwd(), 'apps', 'web', 'public', 'icons', 'qq-bot-wordmark.svg'),
    ...(configuredDir ? [resolve(configuredDir, 'icons', 'yct-logo-wordmark.svg')] : []),
    resolve(process.cwd(), 'assets', 'icons', 'yct-logo-wordmark.svg'),
    resolve(process.cwd(), 'public', 'icons', 'yct-logo-wordmark.svg'),
    resolve(process.cwd(), 'apps', 'web', 'public', 'icons', 'yct-logo-wordmark.svg'),
    resolve(process.cwd(), '..', '..', 'apps', 'web', 'public', 'icons', 'yct-logo-wordmark.svg'),
  ];
  const logoPath = candidates.find((candidate) => existsSync(candidate));
  if (!logoPath) {
    wordmarkDataUri = null;
    return null;
  }
  try {
    wordmarkDataUri = `data:image/svg+xml;base64,${readFileSync(logoPath).toString('base64')}`;
  } catch {
    wordmarkDataUri = null;
  }
  return wordmarkDataUri;
}

const templateCache = new Map<string, string | null>();

function getCardTemplateDataUri(fileName: string): string | null {
  if (templateCache.has(fileName)) {
    return templateCache.get(fileName) ?? null;
  }
  const configuredDir = process.env.QQ_BOT_CARD_ASSET_DIR?.trim();
  const candidates = [
    ...(configuredDir ? [resolve(configuredDir, 'card-templates', fileName)] : []),
    resolve(process.cwd(), 'assets', 'card-templates', fileName),
    resolve(process.cwd(), 'public', 'card-templates', fileName),
    resolve(process.cwd(), 'apps', 'web', 'public', 'card-templates', fileName),
    resolve(process.cwd(), '..', '..', 'apps', 'web', 'public', 'card-templates', fileName),
  ];
  const templatePath = candidates.find((candidate) => existsSync(candidate));
  if (!templatePath) {
    templateCache.set(fileName, null);
    return null;
  }
  try {
    const dataUri = `data:image/svg+xml;base64,${readFileSync(templatePath).toString('base64')}`;
    templateCache.set(fileName, dataUri);
    return dataUri;
  } catch {
    templateCache.set(fileName, null);
    return null;
  }
}

const stickerCache = new Map<string, string | null>();

/** 签文插图与卡片模板同样支持 FILE/ASSET_DIR 覆盖，先找部署包里的 assets 再找 public。 */
function getFortuneStickerDataUri(fileName: string): string | null {
  if (stickerCache.has(fileName)) {
    return stickerCache.get(fileName) ?? null;
  }
  const configuredDir = process.env.QQ_BOT_CARD_ASSET_DIR?.trim();
  const candidates = [
    ...(configuredDir ? [resolve(configuredDir, 'fortune-stickers', fileName)] : []),
    resolve(process.cwd(), 'assets', 'fortune-stickers', fileName),
    resolve(process.cwd(), 'public', 'fortune-stickers', fileName),
    resolve(process.cwd(), 'apps', 'web', 'public', 'fortune-stickers', fileName),
    resolve(process.cwd(), '..', '..', 'apps', 'web', 'public', 'fortune-stickers', fileName),
  ];
  const stickerPath = candidates.find((candidate) => existsSync(candidate));
  if (!stickerPath) {
    stickerCache.set(fileName, null);
    return null;
  }
  try {
    const dataUri = `data:image/png;base64,${readFileSync(stickerPath).toString('base64')}`;
    stickerCache.set(fileName, dataUri);
    return dataUri;
  } catch {
    stickerCache.set(fileName, null);
    return null;
  }
}

let brandLogoDataUri: string | null | undefined;

function renderBrandLogo(x: number, y: number, size: number): string {
  const dataUri = getBrandLogoDataUri();
  if (dataUri) {
    return `<image x="${x}" y="${y}" width="${size}" height="${size}" href="${dataUri}"/>`;
  }
  return [
    `<g transform="translate(${x},${y})">`,
    `<rect x="0" y="2" width="5" height="5" fill="${brandLight}"/>`,
    `<rect x="8" y="2" width="5" height="5" fill="${brandLight}"/>`,
    `<rect x="0" y="11" width="5" height="5" fill="${brandDeep}"/>`,
    `<rect x="8" y="11" width="5" height="5" fill="${brandLight}"/>`,
    '</g>',
  ].join('');
}

function getBrandLogoDataUri(): string | null {
  if (brandLogoDataUri !== undefined) {
    return brandLogoDataUri;
  }
  const configuredDir = process.env.QQ_BOT_CARD_ASSET_DIR?.trim();
  const candidates = [
    ...(configuredDir ? [resolve(configuredDir, 'icons', 'yct-logo.svg')] : []),
    resolve(process.cwd(), 'assets', 'icons', 'yct-logo.svg'),
    resolve(process.cwd(), 'public', 'icons', 'yct-logo.svg'),
    resolve(process.cwd(), 'apps', 'web', 'public', 'icons', 'yct-logo.svg'),
    resolve(process.cwd(), '..', '..', 'apps', 'web', 'public', 'icons', 'yct-logo.svg'),
  ];
  const logoPath = candidates.find((candidate) => existsSync(candidate));
  if (!logoPath) {
    brandLogoDataUri = null;
    return null;
  }
  try {
    const svg = readFileSync(logoPath);
    brandLogoDataUri = `data:image/svg+xml;base64,${svg.toString('base64')}`;
  } catch {
    brandLogoDataUri = null;
  }
  return brandLogoDataUri;
}

function layoutMeta(items: string[], startY = 156): { svg: string; height: number; endY: number } {
  if (items.length === 0) {
    return { svg: '', height: 0, endY: startY - 2 };
  }
  let x = 40;
  let y = startY;
  const svg: string[] = [];
  for (const item of items) {
    const width = Math.max(72, 26 + estimateTextWidth(item, 14));
    if (x + width > 680) {
      x = 40;
      y += 40;
    }
    svg.push(
      `<rect x="${x}" y="${y}" width="${width}" height="30" rx="15" fill="${colors.surfaceMuted}"/>`,
      `<text x="${x + 13}" y="${y + 20}" font-size="14" font-weight="600" fill="${colors.textSecondary}">${escapeXml(shortText(item, 30))}</text>`,
    );
    x += width + 8;
  }
  return { svg: svg.join(''), height: y + 30 - startY, endY: y + 30 };
}

function wrapPlainText(value: string, maxChars: number, maxLines: number): string[] {
  const chars = Array.from(value.trim());
  const lines: string[] = [];
  for (let index = 0; index < chars.length; index += maxChars) {
    lines.push(chars.slice(index, index + maxChars).join(''));
    if (lines.length >= maxLines) {
      break;
    }
  }
  const truncated = chars.length > maxChars * maxLines;
  // 多行时按行数均分，避免「宜...额...我也不知道」被切成 12 + 1、末行只剩一个字。
  // 均分点落在省略号中间时往后挪，别让下一行以「.」开头。
  if (!truncated && lines.length > 1) {
    const perLine = Math.ceil(chars.length / lines.length);
    lines.length = 0;
    let start = 0;
    while (start < chars.length) {
      let end = Math.min(chars.length, start + perLine);
      while (end < chars.length && end - start < maxChars && '.…'.includes(chars[end])) {
        end += 1;
      }
      lines.push(chars.slice(start, end).join(''));
      start = end;
    }
  }
  for (let index = 1; index < lines.length; index += 1) {
    if (/^[，。、；：！？]/u.test(lines[index])) {
      const [punctuation, ...rest] = Array.from(lines[index]);
      lines[index - 1] += punctuation;
      lines[index] = rest.join('');
    }
  }
  if (truncated) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, -1)}…`;
  }
  return lines.length > 0 ? lines : ['今天适合按自己的节奏来。'];
}

/** 天气图标：夜间把带太阳的图标换成月亮版（晴 → 月亮，多云 → 月+云）。 */
function weatherIconName(condition?: string, phase?: string): string {
  const text = String(condition ?? '');
  const dayIcon = /雷/u.test(text)
    ? 'thunderstorm'
    : /雪/u.test(text)
      ? 'weather_snowy'
      : /雨/u.test(text)
        ? 'rainy'
        : /雾|霾/u.test(text)
          ? 'foggy'
          : /阴/u.test(text)
            ? 'cloud'
            : /云/u.test(text)
              ? 'partly_cloudy_day'
              : /晴/u.test(text)
                ? 'sunny'
                : 'partly_cloudy_day';
  if (phase === 'night') {
    if (dayIcon === 'sunny') {
      return 'clear_night';
    }
    if (dayIcon === 'partly_cloudy_day') {
      return 'partly_cloudy_night';
    }
  }
  return dayIcon;
}

/** 天气现象分组：主题色按「现象 × 昼夜阶段」查天空色表，不再把昼夜色混进现象色。 */
type WeatherSkyKey = 'clear' | 'cloud' | 'overcast' | 'rain' | 'snow' | 'fog' | 'thunder' | 'other';

interface WeatherSkyPalette {
  dawn: string;
  day: string;
  /** 正午前后单独提亮：保留饱和度、加明度，只在正午锚点附近出现。 */
  noon: string;
  dusk: string;
  night: string;
}

/**
 * 天空色矩阵：行是天气现象，列是昼夜阶段（清晨 / 白天 / 正午 / 傍晚 / 夜间）。
 * 每个格子都是手选色：清晨统一偏粉、白天保持饱和、正午前后提亮（保留饱和度再加明度）、傍晚偏橙金。
 * 所有色值都按「白图标对比度 ≥ 3:1」挑选（正午色是能保证对比度的最亮值），气温偏移又保持相对亮度不变，
 * 所以天气卡片的图标始终是白色，不会反色。
 */
const weatherSkyColors: Record<WeatherSkyKey, WeatherSkyPalette> = {
  clear: {
    dawn: '#D7758D',
    day: '#3B86C9',
    noon: '#6098CA',
    dusk: '#C9761B',
    night: '#22304A',
  },
  cloud: {
    dawn: '#C46E93',
    day: '#3B9ADA',
    noon: '#499AD1',
    dusk: '#C4842A',
    night: '#2B5478',
  },
  overcast: {
    dawn: '#AF888E',
    day: '#8F9499',
    noon: '#8F9499',
    dusk: '#B28B52',
    night: '#333A44',
  },
  rain: {
    dawn: '#B582A2',
    day: '#4C6A8A',
    noon: '#7C95B1',
    dusk: '#AD8A4E',
    night: '#29384C',
  },
  snow: {
    dawn: '#B780B7',
    day: '#6F93A8',
    noon: '#7997A9',
    dusk: '#BB8835',
    night: '#35485E',
  },
  fog: {
    dawn: '#B18981',
    day: '#7C7B6E',
    noon: '#949489',
    dusk: '#B7894D',
    night: '#3B3A38',
  },
  thunder: {
    dawn: '#B182BF',
    day: '#5D5296',
    noon: '#958DBC',
    dusk: '#C17C1D',
    night: '#2D2A4A',
  },
  other: {
    dawn: '#CF7D7D',
    day: '#2584E8',
    noon: '#4F96E1',
    dusk: '#C68325',
    night: '#243349',
  },
};

/** 天气描述归到天空色矩阵的一行，优先级和天气图标一致。 */
function weatherSkyKey(condition?: string): WeatherSkyKey {
  const text = String(condition ?? '');
  if (/雷/u.test(text)) {
    return 'thunder';
  }
  if (/雪|冰|冻/u.test(text)) {
    return 'snow';
  }
  if (/雨/u.test(text)) {
    return 'rain';
  }
  if (/雾|霾|沙|尘/u.test(text)) {
    return 'fog';
  }
  if (/阴/u.test(text)) {
    return 'overcast';
  }
  if (/云/u.test(text)) {
    return 'cloud';
  }
  if (/晴/u.test(text)) {
    return 'clear';
  }
  return 'other';
}

/** 天空色（离散阶段）：缺省按白天列；预报行的小图标固定用白天列。 */
function weatherSkyColor(condition: string | undefined, phase: string | undefined): string {
  const palette = weatherSkyColors[weatherSkyKey(condition)];
  if (phase === 'dawn') {
    return palette.dawn;
  }
  if (phase === 'dusk') {
    return palette.dusk;
  }
  if (phase === 'night') {
    return palette.night;
  }
  return palette.day;
}

/**
 * 当前时刻的天空色：以日出 / 日落为锚点，在天空色矩阵的列之间插值，
 * 让清晨、白天、正午、傍晚、夜间之间是渐变而不是硬切。
 * 卡片带精确时间（sun.minutes）时用插值；只有阶段或时间异常时退回离散阶段色。
 * 锚点：日出前 1h 起由夜转清晨 → 日出后 30min 为清晨色 → 日出后 2h 为白天色；
 * 正午（日出日落中点）提亮 → 日落前 2h 回到白天色 →
 * 日落后 30min 为傍晚色 → 日落后 2h 回到夜间色。
 */
function weatherSkyColorAtTime(condition: string | undefined, sun: WeatherSun | undefined): string {
  const palette = weatherSkyColors[weatherSkyKey(condition)];
  const sunrise = parseClockMinutes(sun?.sunrise);
  const sunset = parseClockMinutes(sun?.sunset);
  const minutes =
    typeof sun?.minutes === 'number' && Number.isFinite(sun.minutes) ? sun.minutes : null;
  const dayLength = sunrise === null || sunset === null ? 0 : sunset - sunrise;
  if (sunrise === null || sunset === null || minutes === null || dayLength < 240) {
    return weatherSkyColor(condition, sun?.phase);
  }
  const solarNoon = Math.round((sunrise + sunset) / 2);
  const anchors = [
    { minute: sunrise - 60, color: palette.night },
    { minute: sunrise + 30, color: palette.dawn },
    { minute: sunrise + 120, color: palette.day },
    { minute: solarNoon, color: palette.noon },
    { minute: sunset - 120, color: palette.day },
    { minute: sunset + 30, color: palette.dusk },
    { minute: sunset + 120, color: palette.night },
  ];
  const ordered = anchors.every(
    (anchor, index) => index === 0 || anchor.minute > anchors[index - 1]!.minute,
  );
  if (!ordered || minutes <= anchors[0]!.minute || minutes >= anchors[anchors.length - 1]!.minute) {
    return minutes === null ? weatherSkyColor(condition, sun?.phase) : palette.night;
  }
  for (let index = 1; index < anchors.length; index += 1) {
    const previous = anchors[index - 1]!;
    const next = anchors[index]!;
    if (minutes <= next.minute) {
      const ratio = (minutes - previous.minute) / (next.minute - previous.minute);
      const transition = index === 5 ? 'day-dusk' : index === 6 ? 'dusk-night' : undefined;
      return blendSkyColors(previous.color, next.color, ratio, transition);
    }
  }
  return palette.night;
}

/**
 * 气温偏移：在天空色上做色温 / 色调位移，而不是混一层颜色。
 * - 色温：冷端减红加蓝、热端加红减蓝（类似白平衡），幅度随偏离 17℃ 的距离增长；
 * - 偏移后把 HSL 明度校准回原来的相对亮度：只变冷暖不变明度，
 *   白图标对比度不随气温变化，天气卡片也就不会反色。
 * 17℃ 左右为中性；±20℃ 对应最大偏移。
 */
function shiftWeatherColorByTemperature(color: string, temperature: number): string {
  const warmth = clampNumber((temperature - 17) / 20, -1, 1);
  const [red, green, blue] = parseHexColor(color);
  const targetLuminance = relativeLuminance([red, green, blue]);
  // 夜间 / 深色天空本身就压着亮度，色温位移按明度收一点，避免深蓝被推成中性灰。
  const depth = clampNumber(rgbToHsl(red, green, blue).l / 45, 0.5, 1);
  const shifted = rgbToHsl(
    clampChannel(red + warmth * 16 * depth),
    clampChannel(green + warmth * 4 * depth),
    clampChannel(blue - warmth * 18 * depth),
  );
  let low = 0;
  let high = 100;
  let result = hslToHex(shifted);
  for (let step = 0; step < 14; step += 1) {
    const middle = (low + high) / 2;
    const candidate = hslToHex({ h: shifted.h, s: shifted.s, l: middle });
    if (relativeLuminance(parseHexColor(candidate)) > targetLuminance) {
      high = middle;
    } else {
      low = middle;
    }
    result = candidate;
  }
  return result;
}

function relativeLuminance([red, green, blue]: [number, number, number]): number {
  const channel = (value: number): number => {
    const normalized = value / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue);
}

function parseClockMinutes(value?: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(String(value ?? ''));
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 23 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

/**
 * 天空色插值：色相沿色环过渡，饱和度和明度线性插值。
 * 蓝 → 橙如果直接按 RGB 混会经过灰色（互补色相消），
 * 所以「白天 → 傍晚」固定走蓝 → 紫 → 红 → 橙的暖色方向，
 * 「傍晚 → 夜间」同样走橙 → 红 → 紫 → 蓝的暖色方向，避免经过黄绿。
 */
function blendSkyColors(
  from: string,
  to: string,
  weight: number,
  transition?: 'day-dusk' | 'dusk-night',
): string {
  const fromHsl = rgbToHsl(...parseHexColor(from));
  const toHsl = rgbToHsl(...parseHexColor(to));
  const ratio = clampNumber(weight, 0, 1);
  let delta = toHsl.h - fromHsl.h;
  const warmDayToDusk =
    transition === 'day-dusk' && fromHsl.h >= 150 && fromHsl.h <= 270 && toHsl.h <= 90;
  const warmDuskToNight =
    transition === 'dusk-night' && fromHsl.h <= 120 && toHsl.h >= 180 && delta > 0;
  if (warmDayToDusk && delta < 0) {
    delta += 360;
  } else if (warmDuskToNight) {
    delta -= 360;
  } else if (delta > 180) {
    delta -= 360;
  } else if (delta < -180) {
    delta += 360;
  }
  const color = hslToHex({
    h: (fromHsl.h + delta * ratio + 360) % 360,
    // 色相跨度大时中间段降一点饱和度，避免蓝橙/蓝粉过渡中段出现霓虹紫。
    s:
      (fromHsl.s + (toHsl.s - fromHsl.s) * ratio) *
      (1 - clampNumber((Math.abs(delta) - 100) / 260, 0, 0.3) * Math.sin(Math.PI * ratio)),
    l: fromHsl.l + (toHsl.l - fromHsl.l) * ratio,
  });
  return ensureWhiteIconContrast(color);
}

/**
 * 插值后压一道对比度底线：色相 / 明度过渡可能把颜色抬亮，
 * 保证天气卡片的白图标对比度始终 ≥ 3:1，不会反色。
 */
function ensureWhiteIconContrast(color: string): string {
  const [red, green, blue] = parseHexColor(color);
  const hsl = rgbToHsl(red, green, blue);
  const luminanceLimit = 1.05 / 3.05 - 0.05;
  let lightness = hsl.l;
  let result = color;
  while (lightness > 4 && relativeLuminance(parseHexColor(result)) > luminanceLimit) {
    lightness -= 0.5;
    result = hslToHex({ h: hsl.h, s: hsl.s, l: lightness });
  }
  return result;
}

/**
 * 天气主题色：按当前时刻在天空色矩阵里插值，再按气温做保持亮度的色温偏移。
 * 昼夜阶段已经写在矩阵里，所以不拿预报现象一起混色，避免“今天晴、后天雨”把晴天的天空染成雨色。
 */
function resolveWeatherTheme(card: WeatherCard): {
  color: string;
  phaseLabel: string;
  conditionLabel: string;
} {
  const sky = weatherSkyColorAtTime(card.current.condition, card.sun);
  const temperature = Number.parseFloat(card.current.temp.replace(/[−－]/gu, '-'));
  const phase = String(card.sun?.phase ?? '');
  const phaseLabel =
    phase === 'night' ? '夜间' : phase === 'dawn' ? '清晨' : phase === 'dusk' ? '傍晚' : '';
  return {
    color: Number.isFinite(temperature) ? shiftWeatherColorByTemperature(sky, temperature) : sky,
    phaseLabel,
    conditionLabel: phaseLabel
      ? `${card.current.condition} · ${phaseLabel}`
      : card.current.condition,
  };
}

function weatherAlertColor(level?: string): string {
  switch (String(level ?? '').trim()) {
    case '蓝色':
      return '#2F7FD1';
    case '黄色':
      return '#C99512';
    case '橙色':
      return '#E07A26';
    case '红色':
      return '#D64545';
    default:
      return colors.accentGray;
  }
}

/** 预警按种类选图标：风、海浪、雨涝、雷电、冰雪、高温、雾霾、火险各有对应图形。 */
function weatherAlertIconName(alert: WeatherAlert): string {
  const text = `${alert.type ?? ''} ${alert.title ?? ''}`;
  if (/台风|飓风|龙卷|大风|风暴/u.test(text)) {
    return /海上|海浪|浪潮|风暴潮|海区|海洋/u.test(text) ? 'waves' : 'air';
  }
  if (/海浪|大浪|风暴潮|海啸/u.test(text)) {
    return 'waves';
  }
  if (/暴雨|洪水|山洪|渍涝|积水|地质灾害|泥石流|滑坡/u.test(text)) {
    return 'water';
  }
  if (/雷电|雷雨|冰雹|强对流/u.test(text)) {
    return 'thunderstorm';
  }
  if (/暴雪|大雪|道路冰雪|结冰|霜冻|寒潮|低温|严寒|冰冻|冻害/u.test(text)) {
    return 'severe_cold';
  }
  if (/高温|中暑|热浪|酷热/u.test(text)) {
    return 'thermostat';
  }
  if (/大雾|雾|霾|沙尘|扬沙|浮尘|能见度/u.test(text)) {
    return 'foggy';
  }
  if (/森林|草原|火险|火灾/u.test(text)) {
    return 'local_fire_department';
  }
  if (/干旱|旱情/u.test(text)) {
    return 'sunny';
  }
  return 'warning';
}

function parseHexColor(value: string): [number, number, number] {
  const match = /^#([0-9a-fA-F]{6})$/u.exec(value);
  if (!match) {
    return [0, 0, 0];
  }
  const numeric = Number.parseInt(match[1]!, 16);
  return [(numeric >> 16) & 0xff, (numeric >> 8) & 0xff, numeric & 0xff];
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function rgbToHsl(red: number, green: number, blue: number): { h: number; s: number; l: number } {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) {
    return { h: 0, s: 0, l: lightness * 100 };
  }
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue: number;
  if (max === r) {
    hue = ((g - b) / delta) % 6;
  } else if (max === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }
  return { h: (hue * 60 + 360) % 360, s: saturation * 100, l: lightness * 100 };
}

function hslToHex(hsl: { h: number; s: number; l: number }): string {
  const hue = ((hsl.h % 360) + 360) % 360;
  const saturation = clampNumber(hsl.s, 0, 100) / 100;
  const lightness = clampNumber(hsl.l, 0, 100) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const match = Math.floor(hue / 60) % 6;
  const offset = lightness - chroma / 2;
  const channels =
    match === 0
      ? [chroma, secondary, 0]
      : match === 1
        ? [secondary, chroma, 0]
        : match === 2
          ? [0, chroma, secondary]
          : match === 3
            ? [0, secondary, chroma]
            : match === 4
              ? [secondary, 0, chroma]
              : [chroma, 0, secondary];
  return `#${channels
    .map((channel) =>
      clampChannel((channel + offset) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function wrapDescription(description: string[]): string[] {
  const lines: string[] = [];
  for (const paragraph of description) {
    if (!paragraph.trim()) {
      lines.push('');
      continue;
    }
    const chars = Array.from(paragraph);
    for (let index = 0; index < chars.length; index += 34) {
      lines.push(chars.slice(index, index + 34).join(''));
    }
  }
  if (lines.length <= 26) {
    return lines;
  }
  const truncated = lines.slice(0, 26);
  truncated[25] = `${truncated[25].slice(0, -1)}…`;
  return truncated;
}

function estimateTextWidth(value: string, fontSize: number): number {
  return Array.from(value).reduce((width, character) => {
    if (/\s/u.test(character)) {
      return width + fontSize * 0.35;
    }
    return width + (/[\u0000-\u00FF]/u.test(character) ? fontSize * 0.58 : fontSize);
  }, 0);
}

function shortText(value: string, maxChars: number): string {
  const chars = Array.from(value);
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : value;
}

/**
 * 按估算宽度截断。卡片固定 720 宽，中英文混排的长昵称按字数硬截会溢出，
 * 所以页眉、页脚这类自由文本都先量宽度再用省略号收尾。
 */
function clipTextToWidth(value: string, maxWidth: number, fontSize: number): string {
  if (estimateTextWidth(value, fontSize) <= maxWidth) {
    return value;
  }
  const ellipsis = '…';
  const budget = Math.max(0, maxWidth - estimateTextWidth(ellipsis, fontSize));
  const chars = Array.from(value);
  let width = 0;
  let end = 0;
  for (const character of chars) {
    const characterWidth = estimateTextWidth(character, fontSize);
    if (width + characterWidth > budget) {
      break;
    }
    width += characterWidth;
    end += 1;
  }
  return `${chars.slice(0, end).join('')}${ellipsis}`;
}

/**
 * 截断前面的自由文本，但保留末尾的日期/时间。
 * 群昵称可以很长，页眉的“昵称 · 日期”和页脚的“发送人 · 时间”不能把日期时间截掉。
 */
function clipTextKeepingTail(
  value: string,
  maxWidth: number,
  fontSize: number,
  separator = ' · ',
): string {
  const index = value.lastIndexOf(separator);
  if (index <= 0) {
    return clipTextToWidth(value, maxWidth, fontSize);
  }
  const head = value.slice(0, index);
  const tail = value.slice(index);
  const tailWidth = estimateTextWidth(tail, fontSize);
  if (tailWidth >= maxWidth) {
    return clipTextToWidth(value, maxWidth, fontSize);
  }
  return `${clipTextToWidth(head, maxWidth - tailWidth, fontSize)}${tail}`;
}

function fortuneTone(score: number): { label: string; color: string } {
  const label =
    score >= 80
      ? '大吉'
      : score >= 60
        ? '中吉'
        : score >= 40
          ? '小吉'
          : score >= 20
            ? '平'
            : '小凶';
  return { label, color: '#D99A00' };
}

function displayDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.replaceAll('-', '.') : '今天';
}

function normalizeInlineImage(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(text)) {
    return '';
  }
  return text.length <= 1_500_000 ? text : '';
}

function normalizeColor(value: unknown): string {
  const text = String(value ?? '');
  return /^#[0-9a-f]{6}$/i.test(text) ? text : colors.primary;
}

/** 车组等通用卡片可选的涂装图标块；四色齐全才算有效，缺项时退回默认图标。 */
function normalizeLiveryIconTile(value: unknown): LiveryIconTile | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const tile = value as Record<string, unknown>;
  const icon = cleanText(tile.icon, 32);
  return {
    tile: normalizeColor(tile.tile),
    band: normalizeColor(tile.band),
    glyph: normalizeColor(tile.glyph),
    icon: liveryIconPaths24[icon] ? icon : 'directions_railway',
  };
}

function normalizeOptionalImageUrl(value: unknown): string | undefined {
  const text = cleanText(value, 500);
  return /^https:\/\//iu.test(text) ? text : undefined;
}

function materialIconName(value: unknown): string {
  const name = cleanText(value, 32);
  if (name === 'morse') {
    return name;
  }
  return materialIconPaths[name] ? name : 'forum';
}

function normalizeTextArray(value: unknown, maxItems: number, maxLength: number): string[] {
  const items = Array.isArray(value) ? value : [value];
  return items
    .filter((item): item is string => typeof item === 'string')
    .map((item) => cleanText(item, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** 首末班方向清洗：时间只接受 HH:MM，夏/冬季、工作日/休息日字段按需保留。 */
function normalizeMetroDirections(value: unknown, limit: number): MetroTimetableDirection[] {
  return (
    normalizeRows(
      value,
      (row) => {
        const rawDirection = cleanText(row.direction, 8);
        return {
          lineName: cleanText(row.lineName, 20),
          ...(rawDirection === 'up' || rawDirection === 'down'
            ? { direction: rawDirection as 'up' | 'down' }
            : {}),
          destination: cleanText(row.destination, 24) || '未知方向',
          first: cleanMetroClock(row.first),
          last: cleanMetroClock(row.last),
          ...(cleanMetroClock(row.firstWorkday)
            ? { firstWorkday: cleanMetroClock(row.firstWorkday) }
            : {}),
          ...(cleanMetroClock(row.firstRestday)
            ? { firstRestday: cleanMetroClock(row.firstRestday) }
            : {}),
          ...(cleanMetroClock(row.firstSummer)
            ? { firstSummer: cleanMetroClock(row.firstSummer) }
            : {}),
          ...(cleanMetroClock(row.firstWinter)
            ? { firstWinter: cleanMetroClock(row.firstWinter) }
            : {}),
          ...(cleanMetroClock(row.lastWorkday)
            ? { lastWorkday: cleanMetroClock(row.lastWorkday) }
            : {}),
          ...(cleanMetroClock(row.lastRestday)
            ? { lastRestday: cleanMetroClock(row.lastRestday) }
            : {}),
          ...(cleanMetroClock(row.lastSummer)
            ? { lastSummer: cleanMetroClock(row.lastSummer) }
            : {}),
          ...(cleanMetroClock(row.lastWinter)
            ? { lastWinter: cleanMetroClock(row.lastWinter) }
            : {}),
          serviceLabel: cleanText(row.serviceLabel, 12),
        };
      },
      limit,
    ) ?? []
  );
}

function cleanMetroClock(value: unknown): string {
  const text = cleanText(value, 8);
  return /^\d{1,2}:\d{2}$/u.test(text) ? text : '';
}

function normalizeActionRows(
  value: unknown,
): Array<{ label: string; detail?: string; value: string }> | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .slice(0, 10)
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
    .map((row) => {
      const detail = cleanText(row.detail, 40);
      return {
        label: cleanText(row.label, 24) || '项目',
        ...(detail ? { detail } : {}),
        value: cleanText(row.value, 30),
      };
    });
}

function normalizeRows<T>(
  value: unknown,
  normalize: (row: Record<string, unknown>) => T,
  limit = 10,
): T[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value
    .slice(0, limit)
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
    .map(normalize);
}

/** 当地分钟数 0-1439；非法值返回 undefined，主题色会退回离散阶段色。 */
function normalizeMinutes(value: unknown): number | undefined {
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes >= 0 && minutes < 24 * 60
    ? Math.round(minutes)
    : undefined;
}

function cleanText(value: unknown, maxLength: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(number)));
}

function resolveCardFontFiles(): string[] {
  const names = ['HarmonyOS_Sans_SC_Regular.ttf', 'HarmonyOS_Sans_SC_Bold.ttf'];
  const files: string[] = [];
  const configuredDir = process.env.QQ_BOT_CARD_FONT_DIR?.trim();
  for (const name of names) {
    const candidates = [
      ...(configuredDir ? [resolve(configuredDir, name)] : []),
      resolve(process.cwd(), 'assets', 'fonts', name),
      resolve(process.cwd(), 'public', 'fonts', 'harmonyos-sans', name),
      resolve(process.cwd(), 'apps', 'web', 'public', 'fonts', 'harmonyos-sans', name),
      resolve(process.cwd(), 'app', 'fonts', 'harmonyos-sans', name),
      resolve(process.cwd(), 'apps', 'web', 'app', 'fonts', 'harmonyos-sans', name),
      resolve(process.cwd(), '..', '..', 'apps', 'web', 'app', 'fonts', 'harmonyos-sans', name),
      resolve(process.cwd(), '..', 'apps', 'web', 'app', 'fonts', 'harmonyos-sans', name),
    ];
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found) {
      files.push(found);
    }
  }
  return files;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}
