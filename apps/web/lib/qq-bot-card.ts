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

/** 车次 / 车组卡共用：优先本地车型 SVG，其次用色板绘制。 */
export interface LiveryIconTile {
  liveryId?: string;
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
  /** API 核实的可换乘线路数；不从所属线路数量推断未开通站可换乘。 */
  transferCount?: number;
  /** 站区换乘方式、计费条件与核对来源；按独立区块完整换行展示。 */
  transferInfo?: Array<{
    summary: string;
    lineNames: string[];
    /** 不同名出站换乘对端站（如大连站 ⇄ 国铁大连站 / 大连火车站 / 友好广场）。 */
    counterparts?: Array<{ name: string; lines: string[]; railway?: boolean }>;
    conditions: string[];
    source?: string;
    publishedAt?: string;
  }>;
  operators?: string[];
  exits?: {
    count: number;
    codes?: string[];
    available?: boolean;
    items?: Array<{
      code: string;
      description?: string;
      landmarks?: string[];
      facilities?: string[];
      facilityIcons?: string[];
      orientation?: string;
      accessible?: boolean;
      status?: string;
    }>;
  };
  dataSource?: string;
  /** 数据采集/更新时间；作为底部小字，不再占据档案网格。 */
  updatedAt?: string;
  /** CGo OpenMap 官网/数据源二维码（bot 侧预生成 data URI，卡片渲染不访问外网）。 */
  qrDataUri?: string;
  qrCaption?: string;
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
export interface MetroExitCard {
  type: 'metro-exit';
  city: string;
  name: string;
  code: string;
  description?: string;
  landmarks?: string[];
  facilities?: string[];
  facilityIcons?: string[];
  orientation?: string;
  accessible?: boolean;
  status?: string;
  dataSource?: string;
  updatedAt?: string;
  qrDataUri?: string;
  qrCaption?: string;
  footer?: string;
}

export interface MetroLineCard {
  branches?: Array<{ name: string; junction: string; stations: string[] }>;
  type: 'metro-line';
  isLoop?: boolean;
  loopDirection?: 'clockwise' | 'counterclockwise' | 'unknown';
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
  /** transfer 为换乘线路 chip（name/color）；只知道是换乘站时用 isTransfer 标记。 */
  stations: Array<{
    name: string;
    transfer?: Array<{ name: string; color?: string }>;
    isTransfer?: boolean;
    opened?: boolean;
  }>;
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
    /** 延伸站上可换乘的其他线路（贯通对应线路已排除），用于站名后的线路标 chip。 */
    extensionTransfers?: Array<{
      name: string;
      transfer: Array<{ name: string; color?: string }>;
    }>;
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
  /** 标题图标的本地车型资源标识，不接收外部路径或 SVG 内容。 */
  liveryId?: string;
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
  | MetroExitCard
  | MetroLineCard
  | NoticeCard
  | JourneyCard
  | BoardCard;

/** 仅在机器人本地组合已执行的结果，不作为网页卡片接口的输入。 */
interface BatchCard {
  type: 'batch';
  items: Array<{ label: string; reply: string; card?: QqBotCard }>;
  footer?: string;
}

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
    case 'metro-exit':
      return {
        type: 'metro-exit',
        city: cleanText(card.city, 24) || '城市',
        name: cleanText(card.name, 40) || '车站',
        code: cleanText(card.code, 40) || '出口',
        description: cleanText(card.description, 300),
        landmarks: normalizeTextArray(card.landmarks, 100, 300),
        facilities: normalizeTextArray(card.facilities, 100, 300),
        facilityIcons: normalizeTextArray(card.facilityIcons, 100, 80),
        orientation: cleanText(card.orientation, 12),
        accessible: card.accessible === true,
        status: cleanText(card.status, 20),
        dataSource: cleanText(card.dataSource, 80),
        updatedAt: cleanText(card.updatedAt, 40),
        qrDataUri: normalizeInlineImage(card.qrDataUri),
        qrCaption: cleanText(card.qrCaption, 40),
        footer: cleanText(card.footer, 80),
      };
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
              codes: normalizeTextArray((exitsRaw as Record<string, unknown>).codes, 999, 40),
              available: (exitsRaw as Record<string, unknown>).available !== false,
              items:
                normalizeRows(
                  (exitsRaw as Record<string, unknown>).items,
                  (row) => ({
                    code: cleanText(row.code, 40),
                    description: cleanText(row.description, 300),
                    landmarks: normalizeTextArray(row.landmarks, 12, 120),
                    facilities: normalizeTextArray(row.facilities, 100, 300),
                    facilityIcons: normalizeTextArray(row.facilityIcons, 100, 80),
                    orientation: cleanText(row.orientation, 12),
                    accessible: row.accessible === true,
                    status: cleanText(row.status, 12),
                  }),
                  999,
                ) ?? [],
            }
          : undefined;
      const directions = normalizeMetroDirections(card.directions, Number.POSITIVE_INFINITY);
      return {
        type: 'metro-station',
        city: cleanText(card.city, 24) || '城市',
        name: cleanText(card.name, 24) || '车站',
        color: normalizeColor(card.color),
        status: cleanText(card.status, 20),
        lines,
        transfer: normalizeTextArray(card.transfer, 6, 20),
        ...(typeof card.transferCount === 'number'
          ? { transferCount: clampInt(card.transferCount, 0, 99, 0) }
          : {}),
        transferInfo:
          normalizeRows(
            card.transferInfo,
            (row) => {
              const counterparts =
                normalizeRows(
                  row.counterparts,
                  (item) => ({
                    name: cleanText(item.name, 30),
                    lines: normalizeTextArray(item.lines, 4, 20),
                    ...(item.railway === true ? { railway: true } : {}),
                  }),
                  8,
                )?.filter((item) => item.name) ?? [];
              return {
                summary: cleanText(row.summary, 80),
                lineNames: normalizeTextArray(row.lineNames, 8, 20),
                ...(counterparts.length ? { counterparts } : {}),
                conditions: normalizeTextArray(row.conditions, 8, 240),
                source: cleanText(row.source, 100),
                publishedAt: cleanText(row.publishedAt, 20),
              };
            },
            8,
          ) ?? [],
        operators: normalizeTextArray(card.operators, 4, 30),
        ...(exits ? { exits } : {}),
        dataSource: cleanText(card.dataSource, 30),
        updatedAt: cleanText(card.updatedAt, 40),
        qrDataUri: normalizeInlineImage(card.qrDataUri),
        qrCaption: cleanText(card.qrCaption, 40),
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
            name: cleanText(row.name, Number.POSITIVE_INFINITY) || '车站',
            transfer: normalizeLineTransferChips(row.transfer),
            isTransfer: row.isTransfer === true,
            opened: row.opened !== false,
          }),
          Number.POSITIVE_INFINITY,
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
            stations: normalizeTextArray(
              row.stations,
              Number.POSITIVE_INFINITY,
              Number.POSITIVE_INFINITY,
            ),
            extensionStations: normalizeTextArray(
              row.extensionStations,
              Number.POSITIVE_INFINITY,
              Number.POSITIVE_INFINITY,
            ),
            junction: cleanText(row.junction, 24),
            terminal: cleanText(row.terminal, 24),
            extensionTransfers:
              normalizeRows(
                row.extensionTransfers,
                (item) => ({
                  name: cleanText(item.name, Number.POSITIVE_INFINITY),
                  transfer: normalizeLineTransferChips(item.transfer),
                }),
                Number.POSITIVE_INFINITY,
              ) ?? [],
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
        branches:
          normalizeRows(
            card.branches,
            (row) => ({
              name: cleanText(row.name, 200),
              junction: cleanText(row.junction, 100),
              stations: normalizeTextArray(row.stations, Number.POSITIVE_INFINITY, 200),
            }),
            Number.POSITIVE_INFINITY,
          ) ?? [],
        isLoop: card.isLoop === true,
        loopDirection:
          card.loopDirection === 'clockwise' || card.loopDirection === 'counterclockwise'
            ? card.loopDirection
            : 'unknown',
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
        liveryId: normalizeLiveryId(card.liveryId),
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

export function buildQqBotCardSvg(card: QqBotCard | BatchCard): string {
  if (card.type === 'batch') return buildBatchSvg(card);
  const frame = buildCardFrame(card);
  const height = frame.height + 28;
  return wrapCardSvg(
    height,
    [
      renderPanel(frame.color, height),
      renderHeader(frame),
      frame.body,
      renderFooter(frame.footer, height),
    ].join(''),
  );
}

function buildCardFrame(card: QqBotCard): CardFrame {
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
    case 'metro-exit':
      return buildMetroExitCard(card);
    case 'metro-line':
      return buildMetroLineCard(card);
    default:
      return buildGenericCard(card);
  }
}

function buildGenericCard(card: QqBotCard): CardFrame {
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

  return {
    height,
    color: view.color,
    icon: view.icon,
    iconTile: view.iconTile,
    title: view.title,
    eyebrow: view.eyebrow,
    footer: view.footer,
    body: [meta.svg, description, rows].join(''),
  };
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
function buildBoardCard(card: BoardCard): CardFrame {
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
  return {
    height,
    color: '#168F78',
    icon: 'assignment',
    title: `${shortText(card.station, 16)} ${directionLabel}大屏`,
    eyebrow: card.eyebrow || `车站大屏 · ${card.dateLabel} · ${card.clock}`,
    footer: '数据：中国铁路 12306 · 状态由实际时刻推算',
    body: [header, rows, footer].join(''),
  };
}

function buildNoticeCard(card: NoticeCard): CardFrame {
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
  return {
    height,
    color,
    icon: card.icon || 'train',
    title: card.title,
    eyebrow: card.eyebrow || '',
    footer: card.footer || '由雨城通生成',
    body,
  };
}

/**
 * 旅程结算卡：上半部是统计分区（大数字 + 指标 + 说明），下半部列出全部车次的上下车站与时刻。
 */
function buildJourneyCard(card: JourneyCard): CardFrame {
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
  return {
    height,
    color,
    icon: 'train',
    title: card.title,
    eyebrow: card.eyebrow || '旅程结算',
    footer: card.footer || '由雨城通生成',
    body: [meta.svg, statTiles, legs.length > 0 ? legHeader : '', legRows].join(''),
  };
}

function buildStationCard(card: StationCard): CardFrame {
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

  return {
    height,
    color,
    icon: 'train',
    title: name,
    eyebrow: card.eyebrow || '车站档案',
    footer: card.footer || '数据：中国铁路 12306 · rail.re',
    body,
  };
}

/**
 * 同城车站卡：城市封面 + 站名/电报码 chip 网格。
 * chip 按内容自适应宽度并自动换行，一次放下全部同城站，不再分页。
 */
function buildStationListCard(card: StationListCard): CardFrame {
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
  return {
    height,
    color,
    icon: 'location_on',
    title: card.title || `${card.city} 同城车站`,
    eyebrow: card.eyebrow || '同城车站',
    footer: card.footer || '数据：中国铁路 12306 · rail.re',
    body: sections,
  };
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
function buildMetroStationCard(card: MetroStationCard): CardFrame {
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
    `可换乘 ${card.transferCount ?? (card.status === '未开通' ? 0 : Math.max(transfer.length, Math.max(0, lines.length - 1)))} 条`,
    'OpenMap 数据',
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

  // 车站档案：只保留城市/运营单位/换乘等档案信息；数据来源与更新时间降级为底部小字。
  const gridItems = [
    { label: '城市', value: card.city },
    {
      label: '运营单位',
      value: (card.operators ?? []).join('；'),
    },
    { label: '换乘', value: transfer.length > 0 ? transfer.join('、') : '' },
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

  // 换乘条件独立展示，避免“免费”被裁切后遗漏票种/时限；没有核实规则则保留未知说明。
  const transferRows = (card.transferInfo ?? []).filter((info) => info.summary);
  let transferBottom = gridBottom;
  const transferSvgParts: string[] = [];
  if (transferRows.length) {
    transferSvgParts.push(
      `<text x="40" y="${gridBottom + 26}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">换乘方式</text>`,
    );
    let cursorY = gridBottom + 52;
    for (const info of transferRows) {
      transferSvgParts.push(
        `<text x="40" y="${cursorY}" font-size="15" font-weight="700" fill="${colors.text}">${escapeXml(info.summary)}</text>`,
      );
      cursorY += 25;
      const counterpartText = (info.counterparts ?? [])
        .map(
          (counterpart) =>
            `${counterpart.railway ? '国铁' : ''}${counterpart.name}${counterpart.lines.length ? `（${counterpart.lines.join('/')}）` : ''}`,
        )
        .join('、');
      for (const paragraph of [
        info.lineNames.join(' 与 '),
        counterpartText ? `出站换乘站：${counterpartText}` : '',
        ...info.conditions,
      ].filter(Boolean)) {
        for (const line of wrapPlainText(paragraph, 43, 20)) {
          transferSvgParts.push(
            `<text x="40" y="${cursorY}" font-size="13" fill="${colors.textSecondary}">${escapeXml(line)}</text>`,
          );
          cursorY += 22;
        }
      }
      const source = [info.source, info.publishedAt ? `发布 ${info.publishedAt}` : '']
        .filter(Boolean)
        .join(' · ');
      if (source) {
        for (const line of wrapPlainText(source, 52, 6)) {
          transferSvgParts.push(
            `<text x="40" y="${cursorY}" font-size="10.5" fill="${colors.textMuted}">${escapeXml(line)}</text>`,
          );
          cursorY += 18;
        }
      }
      cursorY += 10;
    }
    transferBottom = cursorY - 10;
  }
  const transferSvg = transferSvgParts.join('');

  // 出入口：独立列表；没有出入口数据时连标题一起隐藏。
  const exitItems =
    (card.exits?.items ?? []).filter(Boolean).length > 0
      ? (card.exits?.items ?? []).filter(Boolean)
      : (card.exits?.codes ?? []).filter(Boolean).map((code) => ({
          code,
          description: '',
          landmarks: [] as string[],
          facilities: [] as string[],
          orientation: '',
          accessible: false,
          status: '',
        }));
  const showExits = card.exits?.available !== false && exitItems.length > 0;
  const exitsLabelY = transferBottom + 26;
  const exitsTop = exitsLabelY + 24;
  let exitRowsHeight = 0;
  const chips: string[] = [];
  let exitX = 40;
  let exitY = exitsTop;
  for (const item of exitItems) {
    const icons = metroExitFacilityKinds(item);
    const labelWidth = estimateTextWidth(item.code, 14);
    const width = Math.max(48, labelWidth + 24 + icons.length * 22);
    if (exitX > 40 && exitX + width > 680) {
      exitX = 40;
      exitY += 38;
    }
    chips.push(
      `<rect x="${exitX}" y="${exitY - 17}" width="${width}" height="30" rx="12" fill="${colors.surfaceMuted}"/>` +
        metroExitCodeText(item.code, exitX + 12, exitY + 3, 14, colors.text) +
        icons
          .map((kind, index) =>
            metroExitFacilityIcon(kind, exitX + 18 + labelWidth + index * 22, exitY - 12, color),
          )
          .join(''),
    );
    exitX += width + 8;
  }
  exitRowsHeight = exitItems.length ? exitY - exitsTop + 34 : 0;
  const exitHint = '/地铁 出口 ' + card.city + ' ' + card.name + ' ' + (exitItems[0]?.code || 'A');
  const exitsSvg = showExits
    ? '<text x="40" y="' +
      exitsLabelY +
      '" font-size="12" font-weight="700" fill="' +
      color +
      '">出入口</text>' +
      chips.join('') +
      '<text x="40" y="' +
      (exitsTop + exitRowsHeight + 4) +
      '" font-size="11" fill="' +
      colors.textMuted +
      '">出口详情：' +
      escapeXml(exitHint) +
      '</text>'
    : '';
  const exitsBottom = showExits ? exitsTop + exitRowsHeight + 22 : transferBottom;

  // 首末班：按方向逐行，终点站 + 首末班；有工作日/休息日、夏/冬季时标签化。
  const directions = normalizeMetroDirections(card.directions, Number.POSITIVE_INFINITY).filter(
    (direction) => Boolean(metroDirectionTimes(direction)),
  );
  const timetableLabelY = exitsBottom + 26;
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
  const timetableBottom = directions.length
    ? timetableTop + directions.length * 34
    : exitsBottom + 18;
  const timetableSource =
    directions.length > 0 && card.timetableSource
      ? `<text x="40" y="${timetableBottom + 4}" font-size="10.5" fill="${colors.textMuted}">首末班来源：${escapeXml(
          shortText(card.timetableSource, 62),
        )}</text>`
      : '';
  const timetableSvg = directions.length
    ? `<text x="40" y="${timetableLabelY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">首末班</text>` +
      timetableRows.join('') +
      timetableSource
    : '';

  // 底部：数据来源/更新时间小字 + CGo OpenMap 二维码（不再占用档案网格）。
  const sourceText = [
    card.dataSource ? `数据来源：${card.dataSource}` : '',
    card.updatedAt ? card.updatedAt : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const footerInfoTop = timetableBottom + (timetableSource ? 24 : 8);
  const sourceQrSvg = buildShareQrRegion({
    y: footerInfoTop,
    qrDataUrl: card.qrDataUri,
    caption: card.qrCaption || '扫码打开 CGo OpenMap',
    detail: sourceText,
  });
  const contentBottom = footerInfoTop + 80;
  const height = Math.max(360, contentBottom + 118);

  return {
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
      transferSvg,
      exitsSvg,
      timetableSvg,
      sourceQrSvg,
    ].join(''),
  };
}

/**
 * 地铁线路卡：参照火车班次卡版式。
 * 线路色带 + meta chips + 完整站序；长线分栏，换乘线路按需换行。
 */
function buildMetroLineCard(card: MetroLineCard): CardFrame {
  const color = normalizeColor(card.color);
  const stations = card.stations;
  const isLoop = card.isLoop === true || (card.status || '').includes('环线');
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
    card.branches?.length
      ? `主交路 ${stations.length} 站 · 全线 ${stationCount} 站`
      : `${stationCount} 站`,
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

  sections.push(
    `<text x="40" y="${cursorY}" font-size="12" font-weight="700" letter-spacing="2" fill="${color}">站序</text>`,
  );
  type LineRow = {
    name: string;
    transfer: Array<{ name: string; color?: string }>;
    railColor: string;
    label: string;
    note: string;
    unopened?: boolean;
    isTransfer?: boolean;
    extension?: boolean;
  };
  const mainRows: LineRow[] = stations.map((station, index) => ({
    name: station.name,
    transfer: station.transfer ?? [],
    railColor: color,
    label: String(index + 1).padStart(2, '0'),
    note:
      station.opened === false
        ? '未开通'
        : isLoop
          ? ''
          : index === 0
            ? '始发'
            : index === stations.length - 1
              ? '终到'
              : '',
    unopened: station.opened === false,
    isTransfer: station.isTransfer,
  }));
  const heads: LineRow[] = [];
  const tails: LineRow[] = [];
  for (const entry of card.coverage ?? []) {
    const junctionIndex = stations.findIndex((station) => station.name === entry.junction);
    const side =
      entry.side ||
      (junctionIndex >= 0 && junctionIndex <= (stations.length - 1) / 2 ? 'head' : 'tail');
    const names =
      side === 'head'
        ? [...(entry.extensionStations ?? [])].reverse()
        : (entry.extensionStations ?? []);
    const transferMap = new Map(
      (entry.extensionTransfers ?? []).map((item) => [item.name, item.transfer]),
    );
    const rows = names.map((name, index): LineRow => ({
      name,
      transfer: transferMap.get(name) ?? [],
      railColor: normalizeColor(entry.color),
      label: index === 0 ? `贯通·${coverageShortLineLabel(entry.lineName)}` : '',
      note: '',
      extension: true,
    }));
    (side === 'head' ? heads : tails).push(...rows);
  }
  const rows = [...heads, ...mainRows, ...tails];
  // 贯通线路保留连续单栏，避免跨栏切断接轨段；普通长线按站序从左到右阅读。
  const columnCount = isLoop
    ? 2
    : heads.length || tails.length
      ? 1
      : rows.length > 54
        ? 3
        : rows.length > 24
          ? 2
          : 1;
  const columnWidth = 640 / columnCount;
  const rowsPerColumn = Math.ceil(rows.length / columnCount);
  const rails: string[] = [];
  const nodes: string[] = [];
  const timelineTop = cursorY + (isLoop ? 48 : 28);
  const columnEnds: Array<{ x: number; top: number; bottom: number }> = [];
  let timelineBottom = timelineTop;
  const wrapLabel = (text: string, width: number, fontSize: number): string[] => {
    const lines: string[] = [];
    let line = '';
    for (const glyph of text) {
      if (line && estimateTextWidth(line + glyph, fontSize) > width) {
        lines.push(line);
        line = '';
      }
      line += glyph;
    }
    if (line) lines.push(line);
    return lines;
  };
  for (let column = 0; column < columnCount; column += 1) {
    const columnRows = rows.slice(column * rowsPerColumn, (column + 1) * rowsPerColumn);
    // 顺时针左倒右正，逆时针左正右倒；未知方向只按站序布局，不声称实际行向。
    if (isLoop && column === (card.loopDirection === 'clockwise' ? 0 : 1)) columnRows.reverse();
    const railX = 40 + column * columnWidth + (columnCount === 1 ? 70 : 24);
    const nameX = railX + 18;
    const right = 40 + (column + 1) * columnWidth - 12;
    let y = timelineTop;
    const positions: Array<{ row: LineRow; y: number }> = [];
    for (const row of columnRows) {
      positions.push({ row, y });
      const nameLines = wrapLabel(row.name, right - nameX - (row.note ? 38 : 0), 14);
      const ringColor =
        row.isTransfer || row.transfer.length || row.unopened ? colors.accentGray : row.railColor;
      nodes.push(
        `<text x="${railX - 12}" y="${y + 4}" text-anchor="end" font-size="${row.extension ? 9.5 : 10}" fill="${row.extension ? row.railColor : colors.textMuted}">${escapeXml(row.label)}</text>`,
        `<circle cx="${railX}" cy="${y}" r="5" fill="#FFFFFF" stroke="${ringColor}" stroke-width="2.2"/>`,
        ...nameLines.map(
          (line, index) =>
            `<text x="${nameX}" y="${y + 5 + index * 18}" font-size="14" font-weight="${row.note && !row.unopened ? 700 : 500}" fill="${row.unopened ? colors.textMuted : row.extension ? colors.textSecondary : colors.text}">${escapeXml(line)}</text>`,
        ),
        row.note
          ? `<text x="${right}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="${colors.textMuted}">${escapeXml(row.note)}</text>`
          : '',
      );
      let chipY = y + (nameLines.length - 1) * 18;
      let chipX = nameX + estimateTextWidth(nameLines.at(-1) || '', 14) + 8;
      let chipBottom = chipY + 8;
      const chipRight = right - (row.note ? 38 : 0);
      for (const chip of row.transfer) {
        const labelLines = wrapLabel(chip.name, chipRight - nameX - 12, 9.5);
        const width = Math.max(...labelLines.map((line) => estimateTextWidth(line, 9.5)), 0) + 12;
        if (chipX + width > chipRight) {
          chipX = nameX;
          chipY = chipBottom + 13;
        }
        const height = Math.max(16, labelLines.length * 13 + 3);
        const fill = normalizeColor(chip.color) || colors.surfaceMuted;
        nodes.push(
          `<rect x="${chipX}" y="${chipY - 9}" width="${width}" height="${height}" rx="8" fill="${fill}"/>`,
          ...labelLines.map(
            (line, index) =>
              `<text x="${chipX + width / 2}" y="${chipY + 3 + index * 13}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#FFFFFF">${escapeXml(line)}</text>`,
          ),
        );
        chipBottom = Math.max(chipBottom, chipY - 9 + height);
        chipX += width + 5;
      }
      y = Math.max(y + nameLines.length * 18 + 8, chipBottom + 14);
    }
    // 合并同色线段，延伸段包括接轨站；全部色线先绘制，全部白圆点随后覆盖。
    let run: { color: string; start: number; end: number } | undefined;
    const flushRun = () => {
      if (run)
        rails.push(
          `<line x1="${railX}" y1="${run.start}" x2="${railX}" y2="${run.end}" stroke="${run.color}" stroke-width="3" stroke-linecap="round"/>`,
        );
    };
    for (let index = 1; index < positions.length; index += 1) {
      const previous = positions[index - 1];
      const current = positions[index];
      const segmentColor = current.row.extension ? current.row.railColor : previous.row.railColor;
      if (run?.color === segmentColor) run.end = current.y;
      else {
        flushRun();
        run = { color: segmentColor, start: previous.y, end: current.y };
      }
    }
    flushRun();
    if (positions.length)
      columnEnds.push({ x: railX, top: positions[0].y, bottom: positions[positions.length - 1].y });
    timelineBottom = Math.max(timelineBottom, y);
  }
  if (isLoop && columnEnds.length === 2) {
    const [left, right] = columnEnds;
    const topBend = Math.min(left.top, right.top) - 28;
    const bottomBend = Math.max(left.bottom, right.bottom) + 28;
    rails.push(
      `<path data-loop-join="top" d="M ${left.x} ${left.top} V ${topBend + 20} Q ${left.x} ${topBend} ${left.x + 20} ${topBend} H ${right.x - 20} Q ${right.x} ${topBend} ${right.x} ${topBend + 20} V ${right.top}" fill="none" stroke="${color}" stroke-width="3"/>`,
      `<path data-loop-join="bottom" d="M ${left.x} ${left.bottom} V ${bottomBend - 20} Q ${left.x} ${bottomBend} ${left.x + 20} ${bottomBend} H ${right.x - 20} Q ${right.x} ${bottomBend} ${right.x} ${bottomBend - 20} V ${right.bottom}" fill="none" stroke="${color}" stroke-width="3"/>`,
    );
    timelineBottom = Math.max(timelineBottom, bottomBend + 8);
  }
  const timelineSvg = rails.join('') + nodes.join('');

  // 直通/共线紧凑说明（最多 2 条）。
  const notes = (card.notes ?? []).slice(0, 2);
  const branchSvg: string[] = [];
  for (const branch of card.branches ?? []) {
    let branchY = timelineBottom + 26;
    branchSvg.push(
      `<text x="40" y="${branchY}" font-size="12" font-weight="700" fill="${color}">支线 · ${escapeXml(branch.name)} · 接轨：${escapeXml(branch.junction || '未标注')}</text>`,
    );
    branchY += 28;
    for (const station of branch.stations) {
      branchSvg.push(
        `<circle cx="52" cy="${branchY - 5}" r="4" fill="#FFFFFF" stroke="${color}" stroke-width="2"/><text x="70" y="${branchY}" font-size="14" fill="${colors.text}">${escapeXml(station)}</text>`,
      );
      branchY += 26;
    }
    timelineBottom = branchY;
  }
  const notesTop = timelineBottom + 18;
  const notesSvg = notes
    .map(
      (note, index) =>
        `<text x="40" y="${notesTop + index * 22}" font-size="12" fill="${colors.textMuted}">${escapeXml(
          clipTextToWidth(note, 640, 12),
        )}</text>`,
    )
    .join('');
  const height = Math.max(420, notesTop + Math.max(0, notes.length) * 22 + 112);

  return {
    height,
    color,
    icon: 'train',
    title: card.name,
    eyebrow: card.eyebrow || `${card.city} · 地铁线路`,
    footer: card.footer || 'CGo OpenMap · AGPL-3.0 / ODbL',
    body: [...sections, timelineSvg, branchSvg.join(''), notesSvg].join(''),
  };
}

/** 贯通区段左列简称：3号线支线 → 3支、八通线 → 八通，最多 4 字。 */
function coverageShortLineLabel(lineName: string): string {
  const text = shortText(lineName, 24)
    .replace(/地铁/gu, '')
    .replace(/号线/gu, '')
    .replace(/线/gu, '')
    .trim();
  return text.slice(0, 4) || '贯通';
}

/** 线路卡保留完整换乘名称与数量；站点卡仍使用自身的限制。 */
function normalizeLineTransferChips(value: unknown): Array<{ name: string; color?: string }> {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const record = typeof item === 'string' ? { name: item } : item;
    if (!record || typeof record !== 'object') return [];
    const name = cleanText(record.name, Number.POSITIVE_INFINITY);
    return name ? [{ name, color: normalizeColor(record.color) }] : [];
  });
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

function buildTrainCard(card: TrainCard): CardFrame {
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
  return {
    height,
    color,
    icon: 'train',
    iconTile: { tile, band, glyph, icon, liveryId: card.liveryId },
    title: card.title,
    eyebrow: card.eyebrow || '车次时刻',
    footer: card.footer || '由雨城通生成',
    body,
  };
}

function buildResultCard(card: ResultCard): CardFrame {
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
  return {
    height: 540,
    color,
    icon: card.icon,
    title: card.title,
    eyebrow: card.eyebrow,
    footer: card.footer || '由雨城通生成',
    body,
  };
}

function buildWeatherCard(card: WeatherCard): CardFrame {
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

  return {
    height: forecastTop + forecastBlockHeight + 96,
    color,
    icon: card.sun?.phase === 'night' ? 'partly_cloudy_night' : 'partly_cloudy_day',
    title: `${card.place}天气`,
    eyebrow: `天气${card.region ? ` · ${card.region}` : ''} · ${displayDate(card.date)}`,
    footer: card.footer || '数据来自公开天气服务',
    body,
  };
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

function buildStatsCard(card: StatsCard): CardFrame {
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

  return {
    height: 540,
    color: colors.secondary,
    icon: 'analytics',
    title: '发言统计',
    eyebrow: `群活跃 · ${period} · ${displayDate(card.date)}`,
    footer: card.footer || '数据来自本群消息',
    body,
  };
}

function buildTelegraphCard(card: TelegraphCard): CardFrame {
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

  return {
    height,
    color,
    icon: 'morse',
    title: '中文电码',
    eyebrow: `电报工具 · ${displayDate(card.date)}`,
    footer: card.footer || '码表来自雨城通',
    body: rowsSvg.join(''),
  };
}

function buildGb2312Card(card: Gb2312Card): CardFrame {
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

  return {
    height,
    color,
    icon: 'assignment',
    title: 'GB2312 区位码',
    eyebrow: `答题卡 · ${displayDate(card.date)}`,
    footer: card.footer || '码表来自雨城通',
    body,
  };
}

function buildFortuneCard(card: FortuneCard): CardFrame {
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

  return {
    height: 620,
    color: tone.color,
    icon: 'auto_awesome',
    title: '今日运势',
    eyebrow: `${card.name} · ${displayDate(card.date)}`,
    footer: card.footer || '仅供娱乐',
    body,
  };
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

/** POI、物料与地铁车站共用的扫码区：右侧 72px 二维码 + 左侧说明/来源。 */
function metroExitCodeText(
  code: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  anchor = 'start',
): string {
  const match = /^([A-Za-z]+|\d+)([\s\S]*)$/u.exec(code);
  const main = match?.[1] || code;
  const suffix = match?.[2] || '';
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="700" fill="${fill}">${escapeXml(main)}${suffix ? `<tspan font-size="${size * 0.6}" dy="${size * 0.18}">${escapeXml(suffix)}</tspan>` : ''}</text>`;
}

function metroExitFacilityKinds(item: {
  facilities?: string[];
  facilityIcons?: string[];
  accessible?: boolean;
}): string[] {
  const kinds = item.facilityIcons ?? [];
  return [...new Set(kinds.length ? kinds : item.accessible ? ['wheelchair'] : [])];
}

// 从项目 public/metro-facilities/plain SVG 生成，供机器人离线渲染。
const metroExitFacilityAssets: Record<string, string> = {
  'accessible-elevator':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-631.98 -105.33)"><g clip-path="url(#master_svgg_79_0949)"><rect x="654.6599731445312" y="129.32999420166016" width="39" height="39" rx="0" fill="currentColor" fill-opacity="0"/><rect x="654.6599731445312" y="129.32999420166016" width="39" height="39" rx="0" fill-opacity="0" stroke-opacity="1" stroke="currentColor" fill="none" stroke-width="4"/><path d="M640.6599731445312,183.32999420166016L640.6599731445312,114.32999420166016L648.6599731445312,114.32999420166016L648.6599731445312,183.32999420166016L640.6599731445312,183.32999420166016Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><path d="M699.6599731445312,183.32999420166016L699.6599731445312,114.32999420166016L707.6599731445312,114.32999420166016L707.6599731445312,183.32999420166016L699.6599731445312,183.32999420166016Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><ellipse cx="686.1599731445312" cy="148.82999420166016" rx="2.5" ry="2.5" fill="currentColor" fill-opacity="1"/><ellipse cx="686.1799926757812" cy="142.82999420166016" rx="2.5" ry="2.5" fill="currentColor" fill-opacity="1"/><ellipse cx="686.1799926757812" cy="136.82999420166016" rx="2.5" ry="2.5" fill="currentColor" fill-opacity="1"/><path d="M674.4466095039063,136.44000406728514C674.4466095039063,138.15208716728515,673.0497265039063,139.54000426728516,671.3265805039063,139.54000426728516C669.6034365039062,139.54000426728516,668.2065525039062,138.15208716728515,668.2065525039062,136.44000406728514C668.2065525039062,134.72792086728515,669.6034365039062,133.34000396728516,671.3265805039063,133.34000396728516C673.0497265039063,133.34000396728516,674.4466095039063,134.72792086728515,674.4466095039063,136.44000406728514ZM667.7238789039062,144.92732096728517C667.2407131039063,143.13569836728516,668.3108120039062,141.29413126728517,670.1140105039062,140.81406736728516C671.9172095039063,140.33400396728516,673.7706745039062,141.39723206728516,674.2538405039063,143.18885616728517L675.2205045039062,146.77333696728516L680.2685645039063,146.77364596728515C681.1299645039062,146.77364596728515,681.8282685039062,147.46746596728516,681.8282685039062,148.32333796728517C681.8282685039062,149.17920896728515,681.1299645039062,149.87302796728517,680.2685645039063,149.87333696728516L676.0565125039062,149.87333696728516L676.5441855039062,151.68167096728516L679.5272215039063,151.68167096728516Q682.2721295039063,151.68167096728516,683.1984615039063,154.24895896728515L685.8732915039062,161.66319496728516C685.9439295039062,161.85896296728515,685.9800415039062,162.06536896728517,685.9800415039062,162.27333796728516C685.9800415039062,163.27185296728516,685.1653555039062,164.08130796728517,684.1603905039062,164.08130796728517C683.3921855039063,164.08130796728517,682.7067335039062,163.60197496728514,682.4471475039063,162.88360396728515L679.7719705039062,155.46949196728517Q679.7102165039063,155.29833796728516,679.5272215039063,155.29833796728516L672.9802875039062,155.29797596728517C672.9722115039062,155.29797596728517,672.9641345039063,155.29792196728516,672.9560575039062,155.29781296728515C671.5616055039062,155.31726096728516,670.2782705039062,154.39924096728515,669.9008369039062,152.99968496728516L667.7238789039062,144.92732096728517ZM659.9800415039062,154.78167196728515C659.9800415039062,150.44338396728517,662.9206247039062,146.64916496728515,667.1419921039062,145.54064096728516L667.6586356039063,147.54261596728514C664.3573046039063,148.41669296728514,662.0600605039062,151.38706796728516,662.0600605039062,154.78167196728515C662.0600605039062,158.91920296728514,665.4358644039063,162.27333796728516,669.6001301039063,162.27333796728516C673.2628445039062,162.27333796728516,676.3957805039063,159.65804296728516,677.0272825039062,156.07333796728517L679.1319755039062,156.07333796728517C678.4818875039063,160.80925596728517,674.4107735039063,164.34000396728516,669.6001301039063,164.34000396728516C664.2871017039063,164.34000396728516,659.9800415039062,160.06059496728517,659.9800415039062,154.78167196728515Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><path d="M669.1496582039063,125.34037017821765L672.9599652039062,129.34037013759766L667.9801025390623,129.34037013759766L667.9801025390623,133.34037013759766L672.9601979039063,133.34037013759766L669.1496582039063,137.34061403759765L673.2647891039062,137.34061403759765L678.9802495039063,131.34061523759766L674.9801035039062,131.34061523759766L674.9801035039062,131.34036923759766L678.9802495039063,131.34036923759766L673.2647891039062,125.34037017821765L669.1496582039063,125.34037017821765Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1" transform="matrix(0,-0.9999999403953552,0.9999999403953552,0,542.6399229371623,793.3201277267908)"/><path d="M669.1496582039063,172.33011627196765L672.9599652039062,176.33011623134766L667.9800415039062,176.33011623134766L667.9800415039062,180.33011623134766L672.9601979039063,180.33011623134766L669.1496582039063,184.33036013134765L673.2647891039062,184.33036013134765L678.9802495039063,178.33036133134766L674.9800425039062,178.33036133134766L674.9800425039062,178.33011533134766L678.9802495039063,178.33011533134766L673.2647891039062,172.33011627196765L669.1496582039063,172.33011627196765Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1" transform="matrix(0,0.9999999403953552,0.9999999403953552,0,495.6501796442194,-495.6501295578455)"/></g></g></svg>\n',
  'accessible-ramp':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_88_0789"><rect x="-3.5" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="cell-clip"><rect x="0" y="0" width="85.33" height="85.33"/></clipPath></defs><g transform="translate(-0 -0)"><g clip-path="url(#cell-clip)"><g clip-path="url(#master_svg0_88_0789)"><g><path d="M30.442777875,30.954190286707668Q30.075950875,31.051140576537108,29.713408875,31.16304970053711Q29.350865875,31.27495879053711,28.993218875,31.40163857053711Q28.635568875,31.528318290537108,28.283414875,31.66955554053711Q27.931259875000002,31.810792800537108,27.585192875,31.96635010053711Q27.239123875,32.12190740053711,26.899725875,32.29152300053711Q26.560327575000002,32.46113870053711,26.228169475,32.64452770053711Q25.896009475,32.827916400537106,25.571649575000002,33.02476980053711Q25.247289674999998,33.22162340053711,24.931274375,33.43161060053711Q24.615258175,33.64159770053711,24.308117875,33.86436530053711Q24.000977475,34.08713320053711,23.703229874999998,34.32230710053711Q23.405481375,34.55748060053711,23.117625675,34.804664400537106Q22.829770075,35.05184840053711,22.552291875,35.31062700053711Q22.274812675,35.56940510053711,22.008177775,35.83934310053711Q21.741542375,36.10928060053711,21.486199374999998,36.38992400053711Q21.230855975,36.67056660053711,20.987234075,36.96144340053711Q20.743612775,37.25231980053711,20.512122375,37.55294080053711Q20.280631775,37.85356140053711,20.061661675,38.16342120053711Q19.842691875,38.47328040053711,19.636610975,38.79185770053711Q19.430529575,39.11043360053711,19.237683775,39.43719290053711Q19.044837975,39.76395130053711,18.865551975,40.098342900537105Q18.686265675,40.43273350053711,18.520840875,40.77419470053711Q18.355415775,41.11565430053711,18.204130375,41.46361030053711Q18.052844775,41.81156530053711,17.915953175,42.165432300537105Q17.779061575,42.51929830053711,17.656794075,42.878480300537106Q17.534526465,43.23766130053711,17.427088675,43.60155430053711Q17.319650885,43.96544630053711,17.227223575,44.333440300537106Q17.134796145,44.70143030053711,17.057534605,45.07290230053711Q16.980273095,45.444374300537106,16.918307375,45.81870230053711Q16.856341635,46.193029300537106,16.809775915,46.56958230053711Q16.763210207,46.946136300537106,16.73212282,47.32428130053711Q16.701035427,47.70242730053711,16.685478651,48.08152730053711Q16.669921875,48.460630300537105,16.669921875,48.84005330053711Q16.669921875,49.294203300537106,16.692205932,49.74780430053711Q16.714489989,50.20140830053711,16.759004422,50.653370300537105Q16.803518845,51.10533130053711,16.870156405,51.55456530053711Q16.936793955,52.00379730053711,17.025394115,52.44922030053711Q17.113994305,52.89464530053711,17.224343595,53.33518430053711Q17.334692955,53.77572230053711,17.466525555,54.21031730053711Q17.598358155,54.64491130053711,17.751356475,55.07251330053711Q17.904354775,55.500114300537106,18.078150275,55.919693300537105Q18.251945775,56.339271300537106,18.446119775,56.74981930053711Q18.640293575,57.160366300537106,18.854378175,57.56089030053711Q19.068462875,57.96141430053711,19.301942375,58.35095230053711Q19.535421575,58.74048830053711,19.787733575,59.11809930053711Q20.040045475,59.49571030053711,20.310582175,59.86048730053711Q20.581118775,60.22526530053711,20.869228375,60.576328300537114Q21.157337675,60.92739130053711,21.462325575,61.263893300537106Q21.767313975,61.60039530053711,22.088446175,61.921528300537105Q22.409578275,62.24266030053711,22.746081375,62.54764930053711Q23.082583475,62.852636300537114,23.433646175,63.14074730053711Q23.784708475000002,63.42885230053711,24.149484175,63.69939030053711Q24.514260274999998,63.96992830053711,24.891871475000002,64.22224030053711Q25.269483575000002,64.47455230053711,25.659020375,64.7080303005371Q26.048557275,64.9415093005371,26.449081375,65.15559730053711Q26.849605875,65.36967830053712,27.260150875,65.56385030053711Q27.670696875,65.7580223005371,28.090276875,65.93182030053711Q28.509854875000002,66.10561730053712,28.937457875,66.2586133005371Q29.365058875000003,66.4116173005371,29.799653875,66.5434493005371Q30.234246875,66.67528130053711,30.674786875000002,66.78563330053711Q31.115325875,66.89598430053711,31.560748875,66.98458130053712Q32.006171875,67.07318530053712,32.455405875,67.13982030053711Q32.904639875,67.20645930053712,33.356603875000005,67.25097230053711Q33.808566875,67.2954863005371,34.262168875,67.31776830053711Q34.715770875000004,67.34005330053711,35.169921875,67.34005330053711Q35.584869874999995,67.34005330053711,35.999396875,67.32144930053711Q36.413924875,67.30284530053711,36.827201875,67.26567430053711Q37.240478875,67.22850430053711,37.651671875000005,67.1728403005371Q38.062867874999995,67.11717630053711,38.471152875,67.04312930053712Q38.879439875,66.96908230053711,39.283994875000005,66.87680430053712Q39.688550875000004,66.7845273005371,40.088561874999996,66.67420530053711Q40.488570875,66.56388430053711,40.883231875,66.43573730053711Q41.277894875,66.3075903005371,41.666413875,66.1618763005371Q42.054935875,66.0161633005371,42.436530875,65.85317630053711Q42.818126875000004,65.6901893005371,43.192031875,65.51026130053711Q43.565934874999996,65.3303303005371,43.931396875000004,65.13381530053711Q44.296855875,64.93729830053711,44.653138874999996,64.7245943005371Q45.009421875,64.51189030053712,45.355807874999996,64.28342830053711Q45.702193875,64.0549663005371,46.037990875,63.81119930053711Q46.373786875,63.56743230053711,46.698314875,63.308857300537106Q47.022840875,63.05028130053711,47.335446875,62.77741630053711Q47.648055875,62.50455130053711,47.948115875,62.217941300537106Q48.248176875,61.931335300537114,48.535083875,61.63156130053711Q48.821990875,61.33178730053711,49.095168875,61.01945130053711Q49.368342875,60.70711530053711,49.627242875,60.38284330053711Q49.886138875,60.05857230053711,50.130241875,59.72302030053711Q50.374339875,59.38746630053711,50.603149875,59.04130730053711Q50.831958875,58.69514830053711,51.045013875,58.33907730053711Q51.258071875,57.98300730053711,51.454948875,57.61774030053711Q51.651828875,57.252475300537114,51.832133875,56.87875130053711Q52.012435875,56.50502730053711,52.175803875,56.12359430053711Q52.339171875,55.74216030053711,52.485271875,55.35378630053711Q52.631370875,54.96541230053711,52.759910875,54.57087930053711Q52.888450875,54.176346300537105,52.999175875,53.776445300537105Q53.109893875,53.37654330053711,53.202575875,52.97208030053711Q53.295253875,52.56761530053711,53.369704875,52.159404300537105Q53.444152875,51.75119430053711,53.500224875,51.34005330053711L49.452777875,51.34005330053711Q49.398177875,51.651985300537106,49.330012875,51.96123730053711Q49.261848875,52.27048830053711,49.180244875,52.57646930053711Q49.098640875,52.88245030053711,49.003760875,53.18457830053711Q48.908874875,53.48670430053711,48.800895875,53.78440130053711Q48.692908875,54.08209630053711,48.572036874999995,54.374794300537104Q48.451158875000004,54.667492300537106,48.317618875,54.95463330053711Q48.184077875,55.241775300537114,48.038127875,55.52281230053711Q47.892179875,55.80384830053711,47.734099875,56.078247300537114Q47.576018875,56.35264430053711,47.406110874999996,56.61987830053711Q47.236201875,56.887111300537114,47.054790874999995,57.14667530053711Q46.873374874999996,57.40623830053711,46.680802875,57.657631300537105Q46.488229875,57.90902530053711,46.284864875,58.151771300537106Q46.081498875,58.39451830053711,45.867730875,58.628154300537105Q45.653960874999996,58.86179330053711,45.430196875,59.085874300537114Q45.206430874999995,59.30995530053711,44.973094875,59.52405130053711Q44.739760875,59.73815130053711,44.497302875,59.941858300537106Q44.254842875,60.145565300537115,44.003720875,60.338491300537115Q43.752597875,60.53141830053711,43.493291875,60.71319730053711Q43.233985875,60.89497730053711,42.966991875000005,61.065262300537114Q42.699996875,61.23554630053711,42.425820875,61.39401230053711Q42.151647874999995,61.55247830053711,41.870816875,61.69882430053711Q41.589984875,61.84516930053711,41.303031875,61.979116300537115Q41.016078875000005,62.113060300537114,40.723554875000005,62.23434830053711Q40.431026875,62.35563830053711,40.133483874999996,62.46404230053711Q39.835939875,62.57244330053711,39.533946875,62.667751300537105Q39.231954875,62.76306130053711,38.926089875,62.84509430053711Q38.620223875,62.927128300537106,38.311067875,62.99573130053711Q38.001910875,63.06433130053711,37.690057875,63.11936930053711Q37.378200875000005,63.17441130053711,37.064239875,63.21578230053711Q36.750278875,63.25715230053711,36.434812875,63.28477830053711Q36.119342875,63.31240130053711,35.802970875,63.32622530053711Q35.486594875,63.34005330053711,35.169921875,63.34005330053711Q34.813966875,63.34005330053711,34.458440875,63.32259030053711Q34.102912875,63.30512230053711,33.748672875,63.27023330053711Q33.394431874999995,63.23534430053711,33.042329875,63.18311330053711Q32.690227875000005,63.13088630053711,32.341109875,63.06143930053711Q31.991994875,62.99199630053711,31.646707875,62.90550630053711Q31.301419875,62.81901730053711,30.960792875,62.715690300537105Q30.620164875,62.612362300537114,30.285016875,62.49244130053711Q29.949868875,62.37252430053711,29.621009875,62.23630530053711Q29.292150875,62.100086300537114,28.970370875,61.94789730053711Q28.648591875,61.79570730053711,28.334666875,61.62791030053711Q28.020742875,61.46011330053711,27.715429874999998,61.27711630053711Q27.410117874999997,61.094120300537114,27.114151874999997,60.89636030053711Q26.818185874999998,60.69860030053711,26.532280874999998,60.48655930053711Q26.246376075,60.27451730053711,25.971219975,60.04870430053711Q25.696062075,59.822887300537104,25.432317775,59.58384330053711Q25.168571475,59.344799300537105,24.916872975,59.093099300537105Q24.665174475,58.84140030053711,24.426130275,58.57765530053711Q24.187085175,58.313911300537114,23.961269875,58.038755300537105Q23.735454575,57.763597300537114,23.523412275,57.47769130053711Q23.311369875,57.19178430053711,23.113612175,56.89581830053711Q22.915854475,56.599853300537106,22.732856775000002,56.29454030053711Q22.549859474999998,55.98922730053711,22.382063375,55.67530630053711Q22.214267775,55.361381300537104,22.062077475,55.03960030053711Q21.909886375,54.71782130053711,21.773668275,54.388961300537105Q21.637450174999998,54.06010030053711,21.517532375000002,53.72495430053711Q21.397614975,53.38980630053711,21.294286775,53.049179300537105Q21.190957975,52.708553300537105,21.104468375,52.363266300537106Q21.017978175,52.01797830053711,20.948534975,51.66886130053711Q20.879091275,51.319748300537114,20.826861875,50.967645300537114Q20.774632475,50.61554330053711,20.739743275000002,50.26130330053711Q20.704853575,49.907062300537106,20.687387475,49.551534300537114Q20.669921875,49.19600830053711,20.669921875,48.84005330053711Q20.669921675,48.54313130053711,20.682076975,48.246458300537114Q20.694232475,47.949783300537106,20.718523075,47.65385830053711Q20.742813075,47.35792930053711,20.779197675,47.06324430053711Q20.815582275,46.76855830053711,20.864000275000002,46.47561030053711Q20.912417375,46.182661300537106,20.972787375,45.89193930053711Q21.033157375000002,45.60121930053711,21.105378175,45.31321430053711Q21.177598475,45.02520730053711,21.261548975,44.74040030053711Q21.345499075,44.45559330053711,21.441038575,44.17446130053711Q21.536577675,43.89332830053711,21.643546075,43.61634330053711Q21.750514074999998,43.33935730053711,21.868731975,43.06698430053711Q21.986949475,42.79460930053711,22.116218075,42.52730230053711Q22.245487175,42.25999630053711,22.385591075,41.99820730053711Q22.525694375,41.73641630053711,22.676397275,41.48058130053711Q22.827100275,41.22474530053711,22.988150575,40.97529430053711Q23.149200475,40.72584340053711,23.320327275,40.48319340053711Q23.491454075,40.24054430053711,23.672371875,40.00510410053711Q23.853288675,39.769662900537114,24.043692575,39.54182620053711Q24.234096575,39.31398960053711,24.433668175,39.094139100537106Q24.633238775,38.87428810053711,24.841642375,38.66279170053711Q25.050046875,38.45129490053711,25.266935375,38.24850800053711Q25.483822775,38.04572010053711,25.708830875,37.85198070053711Q25.933837875000002,37.65824170053711,26.166588775,37.47387700053711Q26.399337775,37.289511200537106,26.639440575000002,37.11482910053711Q26.879542875,36.94014640053711,27.126595875,36.77544020053711Q27.373646875,36.61073300053711,27.627235875,36.456278800537106Q27.880822875,36.30182360053711,28.140521874999997,36.15788030053711Q28.400219874999998,36.01393600053711,28.665592875,35.880744000537106Q28.930966875,35.74755190053711,29.201570875,35.62533570053711Q29.472172875,35.50311900053711,29.747551875,35.39208270053711Q30.022931874999998,35.281046900537106,30.302627875,35.18137740053711Q30.582320875,35.08170750053711,30.865861875,34.99357130053711Q31.149402875,34.90543510053711,31.436313875,34.82898040053711L30.442777875,30.954190286707668Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><g><path d="M38.48991395292969,19.34002685546875Q38.637206052929685,19.34002685546875,38.78432035292969,19.332798855468752Q38.93143465292969,19.325571855468752,39.07801725292969,19.31113485546875Q39.224599852929686,19.29669785546875,39.370296452929686,19.275085855468753Q39.515994052929685,19.25347285546875,39.660455752929686,19.22473685546875Q39.804917352929685,19.19600185546875,39.947794952929684,19.16021385546875Q40.090673452929686,19.12442385546875,40.23162265292969,19.08166885546875Q40.37257195292969,19.03891185546875,40.511253352929685,18.989289855468748Q40.64993475292969,18.93966885546875,40.786014552929686,18.88330285546875Q40.92209435292969,18.82693685546875,41.055244452929685,18.76396185546875Q41.18839455292969,18.70098685546875,41.318294552929686,18.631553855468752Q41.44819475292969,18.56212085546875,41.574529752929685,18.486396855468747Q41.700866752929684,18.41067385546875,41.82333475292969,18.32884285546875Q41.94580275292969,18.24701185546875,42.06410975292969,18.159270855468748Q42.18241475292969,18.07152985546875,42.296273752929686,17.978088855468748Q42.410131752929686,17.88464885546875,42.51926675292969,17.78573385546875Q42.62840275292969,17.68681885546875,42.73255475292969,17.58266685546875Q42.83670575292969,17.478516855468747,42.93562175292969,17.369380855468748Q43.03453675292969,17.26024535546875,43.12797775292969,17.146388055468748Q43.22141875292969,17.032529855468752,43.30915975292969,16.91422365546875Q43.396899752929684,16.795917555468748,43.478730752929685,16.673448555468752Q43.56056175292969,16.55097965546875,43.63628575292969,16.424643555468748Q43.712007752929686,16.298307455468752,43.78144075292969,16.16840835546875Q43.85087375292969,16.03850745546875,43.91384875292969,15.90535735546875Q43.97682375292969,15.77220725546875,44.03318975292969,15.63612745546875Q44.089555752929684,15.50004765546875,44.13917775292968,15.36136625546875Q44.188798752929685,15.22268435546875,44.23155575292969,15.08173565546875Q44.27431175292969,14.94078585546875,44.310100752929685,14.79790785546875Q44.345889752929686,14.65503025546875,44.37462475292969,14.510568655468749Q44.403360752929686,14.36610695546875,44.42497275292969,14.22040985546875Q44.446585752929685,14.074712755468749,44.46102375292969,13.92813015546875Q44.47545975292969,13.78154755546875,44.48268675292969,13.634432755468751Q44.48991375292969,13.48731855546875,44.48991375292969,13.34002685546875Q44.48991375292969,13.19273475546875,44.48268575292968,13.04561995546875Q44.47545975292969,12.89850615546875,44.461022752929686,12.75192355546875Q44.44658475292969,12.605340955468751,44.42497275292969,12.45964335546875Q44.403360752929686,12.313945755468751,44.374623752929686,12.16948415546875Q44.345887752929684,12.02502255546875,44.310100752929685,11.88214495546875Q44.274310752929686,11.73926785546875,44.23155475292969,11.598318555468751Q44.18879775292969,11.45736885546875,44.13917775292968,11.31868745546875Q44.089555752929684,11.18000575546875,44.03318975292969,11.043925955468751Q43.97682375292969,10.90784645546875,43.91384875292969,10.77469615546875Q43.85087375292969,10.64154605546875,43.78144075292969,10.51164625546875Q43.712007752929686,10.38174655546875,43.63628475292969,10.25541015546875Q43.56056175292969,10.12907385546875,43.478730752929685,10.00660515546875Q43.396899752929684,9.884136655468751,43.30915875292969,9.76583075546875Q43.22141775292969,9.647524855468749,43.12797675292968,9.53366705546875Q43.03453475292969,9.41980885546875,42.93561975292969,9.31067295546875Q42.83670475292969,9.201537155468749,42.73255375292969,9.097386155468751Q42.62840275292969,8.99323515546875,42.519265752929684,8.89432015546875Q42.41012975292969,8.79540505546875,42.29627275292969,8.70196415546875Q42.182412752929686,8.60852315546875,42.06410775292969,8.52078165546875Q41.94580175292969,8.43303985546875,41.823333752929685,8.35120905546875Q41.70086475292969,8.26937818546875,41.57452875292969,8.193655075468751Q41.448192752929685,8.11793208546875,41.318292652929685,8.048499225468749Q41.188392652929686,7.97906637546875,41.05524345292969,7.91609108546875Q40.922093352929686,7.85311573546875,40.78601365292969,7.79674962546875Q40.64993475292969,7.74038350546875,40.51125245292969,7.69076245546875Q40.372570952929685,7.64114135546875,40.231621752929684,7.59838482546875Q40.09067155292969,7.55562829546875,39.947793952929686,7.51983931546875Q39.80491635292969,7.48405034546875,39.660455752929686,7.45531515546875Q39.515994052929685,7.42657996746875,39.370296452929686,7.40496779246875Q39.22459935292969,7.38335560646875,39.078016752929685,7.36891849346875Q38.93143465292969,7.35448137946875,38.784319852929684,7.34725411746875Q38.637206052929685,7.34002685546875,38.48991395292969,7.34002685546875Q38.34262225292969,7.34002685546875,38.19550805292969,7.34725411746875Q38.048393752929684,7.35448137946875,37.901811552929686,7.36891849346875Q37.755228952929684,7.38335560646875,37.60953095292969,7.40496778446875Q37.46383335292969,7.42657996746875,37.31937165292969,7.45531515546875Q37.17490955292969,7.48405034546875,37.03203205292969,7.51983931546875Q36.88915495292969,7.55562829546875,36.74820615292969,7.59838482546875Q36.60725595292969,7.64114135546875,36.46857455292969,7.69076242546875Q36.329892652929686,7.74038350546875,36.19381285292969,7.79674962546875Q36.05773355292969,7.85311573546875,35.92458345292969,7.91609108546875Q35.79143335292969,7.97906643546875,35.66153335292969,8.04849928546875Q35.53163335292969,8.11793214546875,35.40529675292969,8.19365525546875Q35.278960752929684,8.26937830546875,35.156491952929684,8.35120915546875Q35.03402355292969,8.433040155468749,34.91571785292969,8.52078165546875Q34.79741215292969,8.60852325546875,34.68355415292969,8.70196415546875Q34.569695952929685,8.79540505546875,34.46055985292969,8.89432005546875Q34.351423952929686,8.99323515546875,34.247272952929684,9.097386155468751Q34.14312195292969,9.201537155468749,34.04420665292969,9.31067295546875Q33.94529175292969,9.41980885546875,33.85185095292969,9.53366705546875Q33.75840995292969,9.647524855468749,33.67066835292969,9.76583075546875Q33.58292675292969,9.884136655468751,33.501095752929686,10.00660515546875Q33.419264752929685,10.12907385546875,33.34354185292969,10.25541015546875Q33.26781895292969,10.38174675546875,33.198386152929686,10.51164675546875Q33.12895325292969,10.64154625546875,33.065977952929686,10.77469635546875Q33.00300265292969,10.90784645546875,32.94663655292969,11.043925955468751Q32.890270452929684,11.18000575546875,32.840649652929685,11.31868745546875Q32.79102845292969,11.45736885546875,32.748271952929684,11.598318555468751Q32.70551535292969,11.73926785546875,32.669726352929686,11.88214535546875Q32.633937352929685,12.02502295546875,32.605202152929685,12.16948465546875Q32.57646705292969,12.313945755468751,32.55485485292969,12.45964335546875Q32.53324265292969,12.605340955468751,32.51880575292969,12.75192355546875Q32.50436855292969,12.89850615546875,32.49714125292969,13.04561995546875Q32.48991395292969,13.19273475546875,32.48991395292969,13.34002685546875Q32.48991395292969,13.48731855546875,32.49714125292969,13.63443325546875Q32.50436855292969,13.78154755546875,32.518805652929686,13.92813015546875Q32.53324265292969,14.074712755468749,32.55485485292969,14.22040935546875Q32.57646705292969,14.36610695546875,32.605202152929685,14.510568655468749Q32.633937352929685,14.65503025546875,32.669726352929686,14.79790835546875Q32.70551535292969,14.940785455468749,32.748271952929684,15.081735155468749Q32.791028352929686,15.22268395546875,32.84064945292969,15.36136535546875Q32.890270452929684,15.50004675546875,32.94663645292969,15.63612655546875Q33.00300265292969,15.77220635546875,33.065977952929686,15.90535735546875Q33.12895325292969,16.03850745546875,33.198386152929686,16.16840745546875Q33.26781895292969,16.298307455468752,33.343542052929685,16.424643555468748Q33.41926505292969,16.55097965546875,33.50109605292969,16.67344765546875Q33.58292675292969,16.79591655546875,33.67066855292969,16.914221755468752Q33.75840995292969,17.03252795546875,33.85185095292969,17.14638615546875Q33.94529175292969,17.26024345546875,34.04420685292969,17.36937885546875Q34.14312195292969,17.47851585546875,34.247272952929684,17.58266685546875Q34.351423952929686,17.68681685546875,34.46055985292969,17.78573285546875Q34.569695952929685,17.88464785546875,34.683553952929685,17.978088855468748Q34.797411952929686,18.07152985546875,34.915717552929685,18.15926985546875Q35.034023752929684,18.24701185546875,35.15649225292969,18.32884285546875Q35.27896095292969,18.41067385546875,35.405297252929685,18.486397855468752Q35.53163385292969,18.56212085546875,35.661533852929686,18.631553855468752Q35.79143335292969,18.70098685546875,35.92458345292969,18.76396185546875Q36.05773355292969,18.82693685546875,36.19381335292969,18.88330285546875Q36.329893152929685,18.93966885546875,36.46857455292969,18.989289855468748Q36.60725645292969,19.03891185546875,36.74820615292969,19.08166885546875Q36.88915535292969,19.12442385546875,37.032032452929684,19.16021385546875Q37.17491005292969,19.19600185546875,37.31937165292969,19.22473685546875Q37.46383335292969,19.25347285546875,37.60953095292969,19.275084855468748Q37.75522855292969,19.29669785546875,37.90181115292969,19.31113485546875Q38.048393252929685,19.325571855468752,38.19550805292969,19.33279985546875Q38.34262225292969,19.34002685546875,38.48991395292969,19.34002685546875ZM36.15806965292969,21.80595585546875C32.69041085292969,22.73511185546875,30.632548272929686,26.29943485546875,31.561704632929686,29.76709385546875L35.74812415292969,45.39102185546875C36.47395085292969,48.09984185546875,38.94187875292969,49.87665185546875,41.62349475292969,49.83901585546875Q41.64679175292969,49.83932485546875,41.670089752929684,49.83932485546875L41.670089752929684,49.84002685546875L54.53807675292968,49.84002685546875Q54.85525175292969,49.84002685546875,54.99040575292969,50.12696485546875L60.50351375292969,61.83144785546875L60.504146752929685,61.83114985546875Q60.60968775292969,62.05521385546875,60.74573875292968,62.26218385546875Q60.88178975292969,62.46915485546875,61.04563875292969,62.65489585546875Q61.209483752929685,62.84063685546875,61.39785975292969,63.00144585546875Q61.586234752929684,63.16225785546875,61.79538375292969,63.29493285546875Q62.004529752929685,63.42760485546875,62.230281752929685,63.52949885546875Q62.456033752929685,63.63139385546875,62.69388975292969,63.70047785546875Q62.93173975292969,63.76954985546875,63.176950752929685,63.80443585546875Q63.422160752929685,63.83932085546875,63.66984575292969,63.83932485546875Q63.841758752929685,63.83932485546875,64.01284075292969,63.82247585546875Q64.18392175292968,63.80562585546875,64.35252375292968,63.77208285546875Q64.52113375292969,63.73854785546875,64.68563875292969,63.68864485546875Q64.85014375292968,63.63874085546875,65.00896475292969,63.57295185546875Q65.1677937529297,63.50716785546875,65.31940075292968,63.42613185546875Q65.47101575292969,63.34509285546875,65.61394875292969,63.24958085546875Q65.75688975292968,63.15407585546875,65.88977775292969,63.04502085546875Q66.0226667529297,62.93596285546875,66.14422275292969,62.81439985546875Q66.26578475292969,62.69284485546875,66.37483975292969,62.55995585546875Q66.48390175292968,62.42706685546875,66.57940675292969,62.28412585546875Q66.67491575292968,62.14118985546875,66.75595075292969,61.98958585546875Q66.8369907529297,61.83797485546875,66.90277475292969,61.67914585546875Q66.96856675292969,61.52032485546875,67.0184667529297,61.35581985546875Q67.0683707529297,61.19131485546875,67.1019057529297,61.02270485546875Q67.13544475292969,60.85410285546875,67.15229775292968,60.68301785546875Q67.16914775292969,60.51193985546875,67.16914375292968,60.34002685546875Q67.16913975292968,59.95336185546875,67.08472475292969,59.57603085546875Q67.00030475292968,59.19869585546875,66.83554475292968,58.84889985546875L66.83617775292969,58.84860185546875L61.32307275292969,47.14412685546875Q60.394906752929685,45.17359185546875,58.55558375292969,44.00680885546875Q56.71626275292969,42.84002685546875,54.53807675292968,42.84002685546875L48.523677752929686,42.84002685546875L47.58585575292969,39.34002685546875L55.68587875292969,39.34002685546875L55.68587875292969,39.33942785546875Q55.83323075292969,39.33942785546875,55.97987175292968,39.32498585546875Q56.126512752929685,39.31053885546875,56.27103075292969,39.281791855468754Q56.41554975292969,39.25304785546875,56.55655675292969,39.21027385546875Q56.697562752929684,39.16749985546875,56.83369675292968,39.11110885546875Q56.96983375292969,39.05472185546875,57.099784752929686,38.985259855468755Q57.22973675292969,38.91579985546875,57.35225475292969,38.833932855468746Q57.47477375292969,38.75207185546875,57.588676752929686,38.65859385546875Q57.702583752929684,38.56511685546875,57.806773752929686,38.460921855468754Q57.91096875292969,38.35673185546875,58.00444575292968,38.24282685546875Q58.09792375292969,38.12892185546875,58.17978675292969,38.00640285546875Q58.26165175292969,37.88388485546875,58.33111175292969,37.75393285546875Q58.40057375292969,37.62398185546875,58.45696075292969,37.487846855468746Q58.51335175292969,37.35171085546875,58.55612575292969,37.21070485546875Q58.59889975292968,37.069697855468746,58.62764775292969,36.92517885546875Q58.656394752929685,36.78066085546875,58.67083975292969,36.63401985546875Q58.68528175292968,36.48737885546875,58.68527975292969,36.34002685546875Q58.68528175292968,36.19267685546875,58.670837752929685,36.04603385546875Q58.656394752929685,35.89939085546875,58.62764575292969,35.75487185546875Q58.59889975292968,35.61035185546875,58.55612775292968,35.46934485546875Q58.51335375292969,35.32833885546875,58.456962752929684,35.19220385546875Q58.40057375292969,35.05606985546875,58.33111375292969,34.92611885546875Q58.26165175292969,34.79616585546875,58.17978675292969,34.67364485546875Q58.09792375292969,34.55112885546875,58.00444375292969,34.43722485546875Q57.91096875292969,34.32332185546875,57.806773752929686,34.21912785546875Q57.702583752929684,34.11493685546875,57.58867875292969,34.02145985546875Q57.47477375292969,33.92797885546875,57.35225275292969,33.846112855468746Q57.22973675292969,33.76425185546875,57.099784752929686,33.69478985546875Q56.96983375292969,33.625327855468754,56.83369675292968,33.56893885546875Q56.697562752929684,33.51255185546875,56.55655675292969,33.46977985546875Q56.41554975292969,33.42700585546875,56.27103075292969,33.39825785546875Q56.126512752929685,33.36951285546875,55.97987175292968,33.35506985546875Q55.83323075292969,33.34062785546875,55.68587875292969,33.34062585546875L55.68587875292969,33.34002685546875L45.978159752929685,33.34002685546875L44.11920775292969,26.40232085546875C43.190050752929686,22.93466185546875,39.62572865292969,20.87679985546875,36.15806965292969,21.80595585546875Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><path d="M8.169921875,77.16998291015625L77.169921875,77.16998291015625L77.169921875,65.16998291015625L8.169921875,77.16998291015625Z" fill="currentColor" fill-opacity="1"/></g></g></g></svg>\n',
  'accessible-restroom':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-526.65 -105.33)"><g clip-path="url(#master_svgf_85_1048)"><path d="M545.3462142890625,121.24197146728515C547.3142938890625,121.24197146728515,548.9097362890625,119.69691416728516,548.9097362890625,117.79098776728516C548.9097362890625,115.88506166728516,547.3142938890625,114.34000396728516,545.3462142890625,114.34000396728516C543.3781351890625,114.34000396728516,541.7826928890624,115.88506166728516,541.7826928890624,117.79098776728516C541.7826928890624,119.69691416728516,543.3781351890625,121.24197146728515,545.3462142890625,121.24197146728515ZM557.3253952890625,114.34000396728516L555.5436342890625,114.34000396728516L555.5436342890625,151.15049696728516L557.3253952890625,151.15049696728516L557.3253952890625,114.34000396728516ZM569.1144812890625,121.43182086728515C571.0825572890625,121.43182086728515,572.6780012890625,119.88676306728516,572.6780012890625,117.98083686728516C572.6780012890625,116.07491066728515,571.0825572890625,114.52985299728516,569.1144812890625,114.52985299728516C567.1464022890625,114.52985299728516,565.5509602890625,116.07491066728515,565.5509602890625,117.98083686728516C565.5509602890625,119.88676306728516,567.1464022890625,121.43182086728515,569.1144812890625,121.43182086728515ZM575.4400362890625,138.02780496728516L572.9749602890626,131.46293096728516L572.9749602890626,127.75862396728516L572.6780012890625,127.75862396728516L572.6780012890625,131.93493796728515L576.8354452890625,143.86321496728516L572.6780012890625,143.86321496728516L572.6776462890625,149.61485696728516C572.6776462890625,150.56762696728515,571.8800852890625,151.34000396728516,570.8962402890625,151.34000396728516C569.9123992890625,151.34000396728516,569.1148352890625,150.56762696728515,569.1144812890625,149.61485696728516L569.1144812890625,143.86321496728516L568.5205612890625,143.86321496728516L568.5202022890625,149.61485696728516C568.5202022890625,150.56762696728515,567.7226432890625,151.34000396728516,566.7388002890625,151.34000396728516C565.7549552890625,151.34000396728516,564.9573932890625,150.56762696728515,564.9570392890625,149.61485696728516L564.9570392890625,143.86321496728516L561.3935162890625,143.86321496728516L564.9570392890625,132.12722796728517L564.9570392890625,127.75862396728516L564.6600782890625,127.75862396728516L564.6600782890625,131.46293096728516L562.1947252890625,138.02770996728515C561.9813922890625,138.59583996728514,561.4238392890625,138.97403296728515,560.7995962890625,138.97403296728515C559.9797282890625,138.97403296728515,559.3150942890625,138.33038696728516,559.3150942890625,137.53641096728515C559.3150942890625,137.36885296728516,559.3453402890625,137.20258496728516,559.4041902890625,137.04501696728516L561.6904772890625,130.95628396728515L561.6904772890625,124.88280496728515Q561.6904772890625,123.81072136728515,562.4732762890625,123.05264476728516Q563.2560732890624,122.29456616728515,564.3631172890625,122.29456616728515L573.2719232890624,122.29456616728515Q574.3789672890625,122.29456616728515,575.1617662890625,123.05264476728516Q575.9445652890626,123.81072136728515,575.9445652890626,124.88280496728515L575.9445652890626,130.95628396728515L578.2305712890625,137.04511296728515C578.2896992890625,137.20258496728516,578.3199462890625,137.36885296728516,578.3199462890625,137.53641096728515C578.3199462890625,138.33038696728516,577.6553112890625,138.97403296728515,576.8354452890625,138.97403296728515C576.2112002890625,138.97403296728515,575.6536482890625,138.59583996728514,575.4400362890625,138.02780496728516ZM549.6044312890625,137.54209896728514L549.6044312890625,128.14393896728515L549.3074712890625,128.14393896728515L549.3074712890625,129.29426796728515L549.3134162890625,129.29426796728515L549.3130602890625,149.42500696728516C549.3130602890625,150.37778096728516,548.5154982890625,151.15015396728515,547.5316562890625,151.15015396728515C546.5478133890625,151.15015396728515,545.7502512890625,150.37778096728516,545.7498945890625,149.42500696728516L545.7498945890625,138.11726196728515L545.1559743890625,138.11726196728515L545.1556176890625,149.42500696728516C545.1556176890625,150.37778096728516,544.3580560890625,151.15015396728515,543.3742131890625,151.15015396728515C542.3903712890625,151.15015396728515,541.5928089890625,150.37778096728516,541.5924529890625,149.42500696728516L541.5924529890625,138.11726196728515L541.5865077890625,138.11726196728515L541.5865077890625,128.14393896728515L541.2895476890625,128.14393896728515L541.2892508890625,137.54209896728514C541.2892508890625,138.33607496728516,540.6246158890625,138.97972096728515,539.8047469890626,138.97972096728515C538.9848780590625,138.97972096728515,538.3202430860825,138.33607496728516,538.3199462890625,137.54209896728514L538.3199462890625,124.88849196728516Q538.3199462890625,123.81640906728515,539.1027450590625,123.05833146728516Q539.8855437890625,122.30025386728515,540.9925875890625,122.30025386728515L549.9013922890625,122.30025386728515Q551.0084352890625,122.30025386728515,551.7912342890625,123.05833146728516Q552.5740322890625,123.81641006728516,552.5740322890625,124.88849196728516L552.5737362890625,137.54209896728514C552.5737362890625,138.33607496728516,551.9091002890625,138.97972096728515,551.0892312890625,138.97972096728515C550.2693632890625,138.97972096728515,549.6047272890625,138.33607496728516,549.6044312890625,137.54209896728514Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><path d="M625.5762062890625,139.14000416728516C625.5762062890625,141.79097126728516,623.4271522890625,143.94000436728516,620.7761612890625,143.94000436728516C618.1251692890625,143.94000436728516,615.9761172890625,141.79097126728516,615.9761172890625,139.14000416728516C615.9761172890625,136.48903656728515,618.1251692890625,134.34000396728516,620.7761612890625,134.34000396728516C623.4271522890625,134.34000396728516,625.5762062890625,136.48903656728515,625.5762062890625,139.14000416728516ZM615.2335422890625,152.28165796728516C614.4902112890625,149.50752996728517,616.1365152890625,146.65607196728516,618.9106682890625,145.91274696728516C621.6848222890625,145.16942296728516,624.5363062890625,146.81571196728515,625.2796362890625,149.58983896728515L626.7668132890625,155.14000496728517L634.5330602890625,155.14048396728515C635.8582912890625,155.14048396728515,636.9326022890625,156.21478496728514,636.9326022890625,157.54000496728514C636.9326022890625,158.86522496728514,635.8582912890625,159.93952596728516,634.5330602890625,159.94000396728515L628.0529802890625,159.94000396728515L628.8032452890625,162.74000396728516L633.3925302890625,162.74000396728516Q637.6154632890625,162.74000396728516,639.0405922890625,166.71515996728516L643.1557192890625,178.19526696728516C643.2643892890625,178.49838996728516,643.3199462890625,178.81798896728515,643.3199462890625,179.14000296728517C643.3199462890625,180.68609196728517,642.0665852890625,181.93944196728515,640.5204852890625,181.93944196728515C639.3386302890625,181.93944196728515,638.2840922890625,181.19724996728516,637.8847232890625,180.08493396728517L633.7690692890625,168.60501496728517Q633.6740612890625,168.34000396728516,633.3925302890625,168.34000396728516L623.3203262890625,168.33944296728515C623.3078992890624,168.33944296728515,623.2954752890626,168.33935896728516,623.2830482890625,168.33919496728515C621.1377372890624,168.36930496728516,619.1633762890625,166.94785696728516,618.5827082890625,164.78079996728516L615.2335422890625,152.28165796728516ZM603.3199462890625,167.54000496728514C603.3199462890625,160.82265896728515,607.8439201890625,154.94773696728515,614.3383322890625,153.23131396728516L615.1331682890625,156.33114396728516C610.0541967890625,157.68455296728516,606.5199756890624,162.28384596728515,606.5199756890624,167.54000496728514C606.5199756890624,173.94650696728516,611.7135200890625,179.14000296728517,618.1200822890625,179.14000296728517C623.7550272890625,179.14000296728517,628.5749302890625,175.09051496728517,629.5464722890625,169.54000496728514L632.7844602890625,169.54000496728514C631.7843242890625,176.87303496728515,625.5210722890625,182.34000396728516,618.1200822890625,182.34000396728516C609.9461927890625,182.34000396728516,603.3199462890625,175.71382096728516,603.3199462890625,167.54000496728514Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1" transform="matrix(-1,0,0,1,1206.639892578125,0)"/></g></g></svg>\n',
  escalator:
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10" /></clipPath><clipPath id="master_svg1_79_0824"><rect x="103.33000183105469" y="-2" width="89.33000183105469" height="89.32999420166016" rx="12" /></clipPath><clipPath id="master_svg2_79_0849"><rect x="110.99992370605469" y="11.297119140625" width="59.199989318847656" height="59.199989318847656" rx="0" /></clipPath><clipPath id="master_svg3_79_0856"><rect x="208.66000366210938" y="-2" width="89.33000183105469" height="89.32999420166016" rx="12" /></clipPath><clipPath id="master_svg4_79_0884"><rect x="285.0308532714844" y="10.7923583984375" width="59.626407623291016" height="59.626407623291016" rx="0" /></clipPath><clipPath id="master_svg5_79_0893"><rect x="313.989990234375" y="-2" width="89.33000183105469" height="89.32999420166016" rx="12" /></clipPath><clipPath id="master_svg6_79_0949"><rect x="419.32000732421875" y="-2" width="89.33000183105469" height="89.32999420166016" rx="12" /></clipPath><clipPath id="master_svg7_79_0965"><rect x="443.99993896484375" y="27" width="34" height="34" rx="0" /></clipPath><clipPath id="master_svg8_78_2112"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13" /></clipPath><clipPath id="master_svg9_79_0768"><rect x="-3" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13" /></clipPath><clipPath id="master_svga_79_0785"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13" /></clipPath><clipPath id="master_svgb_79_0802"><rect x="207.66000366210938" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13" /></clipPath><clipPath id="master_svgc_79_1151"><rect x="312.489990234375" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5" /></clipPath><clipPath id="master_svgd_79_0990"><rect x="419.32000732421875" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12" /></clipPath><clipPath id="master_svge_78_1937"><rect x="522.6500244140625" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14" /></clipPath><clipPath id="master_svgf_78_1973"><rect x="-4" y="206.6599884033203" width="93.33000183105469" height="93.32999420166016" rx="14" /></clipPath><clipPath id="master_svgg_79_0744"><rect x="102.33001708984375" y="207.6599884033203" width="91.33000183105469" height="91.32999420166016" rx="13" /></clipPath><clipPath id="master_svgh_78_2028"><rect x="207.66001892089844" y="207.66000366210938" width="91.33000183105469" height="91.32999420166016" rx="13" /></clipPath><clipPath id="master_svgi_79_1021"><rect x="311.9900207519531" y="206.6599884033203" width="93.33000183105469" height="93.32999420166016" rx="14" /></clipPath><clipPath id="master_svgj_79_1021"><rect x="315.9900207519531" y="210.6599884033203" width="85.33000183105469" height="85.32999420166016" rx="10" /></clipPath><mask id="master_svgk_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="350.6599426269531" y="212.6599884033203" width="50" height="50"><path d="M350.6599426269531,224.56475040332032L388.7551806269531,262.6599884033203L400.6599426269531,236.46951340332032L395.8980366269531,212.6599884033203L364.9456566269531,215.04094080332032L350.6599426269531,224.56475040332032Z" fill="currentColor" fill-opacity="1" /></mask><clipPath id="master_svgl_78_1954"><rect x="421.32000732421875" y="210.66000366210938" width="85.33000183105469" height="85.32999420166016" rx="10" /></clipPath></defs><g transform="translate(-315.99 0)"><g clip-path="url(#master_svg5_79_0893)"><path d="M344,47L358,37.222222L358,32C358,28.134006499999998,354.865993,25,351,25C347.1340065,25,344,28.134006499999998,344,32L344,47Z" fill="currentColor" fill-opacity="1" /><ellipse cx="350.5" cy="17" rx="6.5" ry="6" fill="currentColor" fill-opacity="1" /><path d="" fill="currentColor" fill-opacity="0" /><path d="" fill="currentColor" fill-opacity="0" /><path d="" fill="currentColor" fill-opacity="0" /><path d="M380.701496,46.333332L384.858231,46.333332Q394,46.333332,394,37.166666Q394,28.0000005,384.858231,28L377.129139,28L338.443834,56.703117L332.325788,56.703117Q327.8544292,56.680842999999996,325.43649387,59.034228999999996Q323,61.405678,323,65.833332Q323,75,332.1785712,75L342.415781,75L380.701496,46.333332ZM390,37.166666Q390,42.333332999999996,384.858231,42.333332999999996L379.36993,42.333332999999996L341.084217,71L332.1785712,71Q327,71,327,65.833332Q327,63.094322,328.2264004,61.900661Q329.4713588,60.68894,332.325788,60.703117L339.765706,60.703117L378.451008,32L384.858231,32Q390,32,390,37.166666Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1" /></g></g></svg>',
  'family-restroom':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-421.32 -105.33)"><g clip-path="url(#master_svge_85_1085)"><g><path d="M491.51971463671873,123.00006866455078Q491.51971463671873,123.14736036455078,491.51248563671874,123.29447506455078Q491.50526063671873,123.44158936455078,491.49082363671874,123.58817196455078Q491.47638463671876,123.73475456455078,491.45477263671876,123.88045116455078Q491.43315863671876,124.02614876455078,491.4044246367188,124.17061046455078Q491.37568863671873,124.31507206455078,491.3398986367188,124.45795016455078Q491.30411163671874,124.60082726455079,491.26135463671875,124.74177696455078Q491.21859763671875,124.88272576455078,491.16897563671876,125.02140716455078Q491.11935463671875,125.16008856455078,491.0629886367187,125.29616836455078Q491.00662263671876,125.43224816455078,490.94364563671877,125.56539916455078Q490.88067263671877,125.69854926455078,490.81124163671876,125.82844926455078Q490.74180763671876,125.95834926455078,490.6660846367188,126.08468536455078Q490.59036063671874,126.21102146455078,490.5085296367188,126.33348946455078Q490.42669863671875,126.45595836455078,490.33895863671876,126.57426356455078Q490.25121663671877,126.69256976455078,490.1577756367187,126.80642796455078Q490.06433463671874,126.92028526455078,489.96541763671877,127.02942066455078Q489.86650263671874,127.13855766455077,489.76235163671873,127.24270866455078Q489.65819963671873,127.34685866455078,489.54906463671875,127.44577466455078Q489.4399296367188,127.54468966455079,489.3260726367188,127.63813066455079Q489.21221163671873,127.73157166455078,489.09390663671877,127.81931166455078Q488.97560163671875,127.90705366455079,488.8531326367187,127.98888466455078Q488.73066363671876,128.0707156645508,488.6043286367188,128.14643966455077Q488.47799063671874,128.22216266455078,488.3480926367188,128.29159566455078Q488.21819163671876,128.3610286645508,488.08504063671876,128.42400366455078Q487.95188863671876,128.48697866455078,487.81581163671876,128.54334466455077Q487.6797296367188,128.59971066455077,487.54104963671875,128.64933166455077Q487.40236863671873,128.69895366455077,487.26142163671875,128.7417106645508Q487.1204696367187,128.7844656645508,486.9775926367187,128.82025566455079Q486.83471463671873,128.85604366455078,486.69025463671875,128.8847786645508Q486.5457916367188,128.91351466455077,486.40009463671873,128.93512666455078Q486.25439863671875,128.95673966455078,486.10781463671873,128.97117666455077Q485.96123463671876,128.98561366455078,485.8141196367188,128.99284166455078Q485.6670076367187,129.00006866455078,485.51971463671873,129.00006866455078Q485.37242163671874,129.00006866455078,485.22530763671875,128.99284066455078Q485.07819363671877,128.98561366455078,484.93161163671874,128.97117666455077Q484.7850286367187,128.95673966455078,484.63933063671874,128.93512766455078Q484.49363363671876,128.91351466455077,484.3491716367188,128.8847786645508Q484.20470963671875,128.85604366455078,484.06183363671875,128.82025566455079Q483.91895563671875,128.7844656645508,483.77800663671877,128.7417106645508Q483.63705663671874,128.69895366455077,483.4983746367187,128.64933166455077Q483.35969263671876,128.59971066455077,483.22361263671877,128.54334466455077Q483.0875326367188,128.48697866455078,482.9543816367187,128.42400366455078Q482.8212326367188,128.3610286645508,482.69133363671875,128.29159566455078Q482.56143363671873,128.22216266455078,482.43509663671875,128.14643866455077Q482.3087606367188,128.0707156645508,482.18629263671875,127.98888466455078Q482.0638236367187,127.90705366455079,481.94551863671876,127.81931266455078Q481.82721263671874,127.73157166455078,481.71335463671875,127.63813066455079Q481.59949663671875,127.54469066455079,481.4903606367188,127.44577566455078Q481.38122363671874,127.34686066455077,481.27707263671874,127.24270866455078Q481.17292163671874,127.13855866455079,481.07400663671876,127.02942266455078Q480.97509163671873,126.92028716455079,480.88165163671874,126.80642986455078Q480.78820963671876,126.69257166455078,480.7004666367188,126.57426546455078Q480.6127266367188,126.45595936455078,480.53089563671875,126.33349036455078Q480.44906463671873,126.21102146455078,480.37334163671875,126.08468536455078Q480.29761863671877,125.95834926455078,480.22818663671876,125.82845016455079Q480.15875363671876,125.69854926455078,480.09577863671876,125.56539916455078Q480.03280263671877,125.43224906455077,479.97643663671874,125.29616926455078Q479.9200706367188,125.16008946455078,479.8704486367188,125.02140806455078Q479.82082963671877,124.88272616455077,479.7780726367188,124.74177746455078Q479.7353156367187,124.60082766455078,479.69952663671876,124.45794966455078Q479.66373763671874,124.31507206455078,479.63500163671875,124.17061046455078Q479.6062656367188,124.02614876455078,479.58465463671877,123.88045166455078Q479.56304363671876,123.73475456455078,479.5486066367188,123.58817196455078Q479.5341706367187,123.44158936455078,479.52694163671873,123.29447456455078Q479.51971463671873,123.14736036455078,479.51971463671873,123.00006866455078Q479.51971463671873,122.85277656455078,479.52694263671873,122.70566176455078Q479.5341706367187,122.55854796455078,479.5486066367188,122.41196536455078Q479.56304363671876,122.26538276455078,479.58465463671877,122.11968516455079Q479.6062656367188,121.97398756455078,479.63500163671875,121.82952596455078Q479.66373763671874,121.68506436455078,479.69952563671876,121.54218676455078Q479.7353156367187,121.39930966455078,479.7780726367188,121.25836036455078Q479.82082963671877,121.11741066455077,479.8704496367188,120.97872926455078Q479.9200706367188,120.84004756455079,479.97643663671874,120.70396776455078Q480.03280263671877,120.56788826455079,480.09577763671876,120.43473796455078Q480.15875363671876,120.30158786455078,480.22818663671876,120.17168806455078Q480.29761863671877,120.04178836455078,480.37334163671875,119.91545196455078Q480.44906463671873,119.78911566455078,480.53089563671875,119.66664696455078Q480.6127266367188,119.54417846455078,480.70046763671877,119.42587256455079Q480.78820963671876,119.30756666455078,480.88165163671874,119.19370886455079Q480.97509163671873,119.07985066455078,481.07400563671877,118.97071476455078Q481.17292163671874,118.86157896455079,481.27707263671874,118.75742796455079Q481.38122363671874,118.65327696455078,481.4903606367188,118.55436196455078Q481.59949563671876,118.45544686455078,481.71335363671875,118.36200596455078Q481.82721163671874,118.26856496455078,481.94551763671876,118.18082346455078Q482.0638236367187,118.09308166455078,482.18629163671875,118.01125086455077Q482.3087596367188,117.92941999455078,482.43509663671875,117.85369688455079Q482.56143363671873,117.77797389455078,482.69133363671875,117.70854103455078Q482.8212326367188,117.63910818455078,482.9543816367187,117.57613289455078Q483.0875326367188,117.51315754455078,483.22361263671877,117.45679143455078Q483.35969263671876,117.40042531455079,483.4983736367187,117.35080426455077Q483.63705663671874,117.30118316455078,483.77800663671877,117.25842663455079Q483.91895563671875,117.21567010455078,484.06183363671875,117.17988112455077Q484.20470963671875,117.14409215455078,484.3491716367188,117.11535696455078Q484.49363363671876,117.08662177655079,484.63933063671874,117.06500960155078Q484.7850286367187,117.04339741555079,484.93161063671874,117.02896030255079Q485.07819363671877,117.01452318855078,485.22530763671875,117.00729592655078Q485.37242163671874,117.00006866455078,485.51971463671873,117.00006866455078Q485.6670076367187,117.00006866455078,485.81412163671877,117.00729592655078Q485.96123463671876,117.01452318855078,486.1078166367187,117.02896030255079Q486.25439863671875,117.04339741555079,486.40009463671873,117.06500959355078Q486.5457916367188,117.08662177655079,486.69025463671875,117.11535696455078Q486.83471463671873,117.14409215455078,486.9775926367187,117.17988112455077Q487.1204696367187,117.21567010455078,487.26142163671875,117.25842663455079Q487.40236863671873,117.30118316455078,487.54104963671875,117.35080423455078Q487.6797296367188,117.40042531455079,487.81581163671876,117.45679143455078Q487.95188863671876,117.51315754455078,488.08504063671876,117.57613289455078Q488.21819163671876,117.63910824455078,488.3480926367188,117.70854109455078Q488.47799063671874,117.77797395455079,488.6043266367187,117.85369706455079Q488.73066363671876,117.92942011455078,488.8531326367187,118.01125096455078Q488.97560163671875,118.09308196455078,489.09390863671877,118.18082346455078Q489.21221363671873,118.26856506455078,489.3260726367188,118.36200596455078Q489.4399296367188,118.45544686455078,489.54906863671874,118.55436186455078Q489.6582026367187,118.65327696455078,489.76235363671873,118.75742796455079Q489.86650463671873,118.86157896455079,489.96541963671876,118.97071476455078Q490.06433463671874,119.07985066455078,490.1577776367187,119.19370886455079Q490.25121663671877,119.30756666455078,490.33895863671876,119.42587256455079Q490.42670063671875,119.54417846455078,490.5085296367188,119.66664696455078Q490.59036063671874,119.78911566455078,490.6660846367188,119.91545196455078Q490.74180563671877,120.04178856455079,490.81123963671877,120.17168856455078Q490.88067263671877,120.30158806455078,490.94364763671877,120.43473816455078Q491.00662263671876,120.56788826455079,491.0629886367187,120.70396776455078Q491.11935463671875,120.84004756455079,491.16897563671876,120.97872926455078Q491.21859763671875,121.11741066455077,491.26135663671874,121.25836036455078Q491.30411163671874,121.39930966455078,491.33990063671877,121.54218716455078Q491.37568663671874,121.68506476455079,491.4044226367188,121.82952646455078Q491.43315863671876,121.97398756455078,491.45477063671876,122.11968516455079Q491.47638363671877,122.26538276455078,491.49082163671875,122.41196536455078Q491.50525863671874,122.55854796455078,491.51248563671874,122.70566176455078Q491.51971463671873,122.85277656455078,491.51971463671873,123.00006866455078ZM492.01971463671873,146.44050566455078L496.17023063671877,157.85442366455078L496.1706996367187,157.85425566455078Q496.23606863671876,158.0340156645508,496.32802563671873,158.20173266455078Q496.41998263671877,158.36945366455078,496.53638863671875,158.52122466455077Q496.65279763671873,158.6729966645508,496.79094463671873,158.8052936645508Q496.92909263671874,158.93759166455078,497.08575863671877,159.04732466455079Q497.24242363671874,159.1570586645508,497.41396563671873,159.24167666455077Q497.58550263671873,159.3262976645508,497.76792163671877,159.38382766455078Q497.95034063671875,159.44136066455079,498.13939063671876,159.47046266455078Q498.32843963671877,159.49956466455077,498.51971463671873,159.4995686645508Q498.64250763671873,159.4995686645508,498.76470763671875,159.48753366455077Q498.88690963671877,159.47549466455078,499.00733963671877,159.45153766455078Q499.12777363671876,159.42758566455078,499.24527763671875,159.3919406645508Q499.36278163671875,159.35629666455077,499.47622663671876,159.30930366455078Q499.58967363671877,159.2623136645508,499.6979676367188,159.2044296645508Q499.8062606367188,159.14654566455079,499.90835763671873,159.0783236645508Q500.01045763671874,159.01010166455077,500.10537863671874,158.9322056645508Q500.20029863671874,158.85430866455079,500.28712663671877,158.76747866455077Q500.37395463671874,158.68065666455078,500.45185463671874,158.5857316645508Q500.52975263671874,158.49081466455078,500.59797063671874,158.3887096645508Q500.66619263671873,158.28661366455077,500.72407563671874,158.17832166455077Q500.78195963671874,158.07003066455079,500.82894863671874,157.95658066455078Q500.8759426367188,157.8431396645508,500.91158663671877,157.72563166455078Q500.94723163671875,157.60812766455078,500.97118563671876,157.4876936645508Q500.99514163671876,157.3672636645508,501.0071776367188,157.2450636645508Q501.01921463671874,157.12286366455078,501.01921463671874,157.00006866455078Q501.01921463671874,156.5597186645508,500.86872863671874,156.14588166455079L500.86919763671875,156.14571366455078L497.01971463671873,145.55963166455078L497.01971463671873,135.00006866455078Q497.01971463671873,133.1361086645508,495.70169463671874,131.81808866455077Q494.38367463671875,130.50006866455078,492.51971463671873,130.50006866455078L477.5197143367187,130.50006866455078Q475.65575363671877,130.50006866455078,474.33773423671875,131.81808866455077Q473.0197143367188,133.1361086645508,473.0197143367188,135.00006866455078L473.0197143367188,145.55963166455078L469.1702308667187,156.14571366455078L469.17070030671874,156.14588166455079Q469.0202143192287,156.5597186645508,469.0202143192287,157.00006866455078Q469.02021431922975,157.12286366455078,469.03225009371874,157.2450636645508Q469.04428586771877,157.3672636645508,469.06824150271876,157.4876936645508Q469.09219714271876,157.60812766455078,469.1278419467188,157.72563166455078Q469.16348673671877,157.8431396645508,469.21047741671873,157.95658066455078Q469.25746810671876,158.07003066455079,469.31535211671877,158.17832166455077Q469.37323614671874,158.28661366455077,469.44145601671875,158.3887096645508Q469.5096759167188,158.49081466455078,469.58757471671873,158.5857316645508Q469.66547345671876,158.68065666455078,469.75230091671875,158.76747866455077Q469.83912843671874,158.85430866455079,469.9340484167187,158.9322056645508Q470.0289683367188,159.01010166455077,470.1310665367188,159.0783236645508Q470.23316493671877,159.14654566455079,470.34145833671874,159.2044296645508Q470.44975163671876,159.2623136645508,470.56319703671875,159.30930366455078Q470.6766426367187,159.35629666455077,470.79414773671874,159.3919406645508Q470.9116529367187,159.42758566455078,471.0320859367188,159.45153766455078Q471.1525192367188,159.47549466455078,471.27472063671877,159.48753366455077Q471.39692213671873,159.4995686645508,471.5197143367188,159.4995686645508Q471.71098993671876,159.49956466455077,471.90003803671874,159.47046266455078Q472.08908603671875,159.44136066455079,472.27150443671877,159.38382766455078Q472.45392273671877,159.32630166455078,472.62546303671877,159.24168366455078Q472.79700373671875,159.15706666455077,472.95367093671877,159.04732866455078Q473.11033823671875,158.93759166455078,473.24848463671873,158.8052936645508Q473.38663053671877,158.6729966645508,473.5030379367187,158.52122466455077Q473.61944583671874,158.36945366455078,473.7114038367188,158.20173666455076Q473.8033619367188,158.0340156645508,473.86872863671874,157.85425566455078L473.86919783671874,157.85442366455078L478.0197143367187,146.44050566455078L478.0197143367187,140.00006866455078L478.5197143367187,140.00006866455078L478.5197143367187,147.59547566455078L472.5197143367188,168.00006866455078L478.5197143367187,168.00006866455078L478.5197143367187,178.00006866455078L478.5203142367188,178.00006866455078Q478.5203142367188,178.1474226645508,478.5347566367187,178.2940596645508Q478.54920003671873,178.44070466455076,478.57794573671873,178.58522066455077Q478.60669323671874,178.72974366455077,478.64946653671876,178.87075066455077Q478.69223973671876,179.01175666455077,478.74862863671876,179.14788866455078Q478.80501743671874,179.28402666455077,478.87447933671876,179.41397866455077Q478.94394013671877,179.54392966455077,479.02580363671876,179.66644266455077Q479.10766763671876,179.78896366455078,479.20114663671876,179.90286666455077Q479.29462663671876,180.01677366455078,479.3988176367188,180.12096366455077Q479.5030116367187,180.22515866455078,479.6169156367188,180.3186336645508Q479.73081963671876,180.4121136645508,479.8533366367187,180.49397266455077Q479.97585463671874,180.57583966455078,480.10580663671874,180.64530166455077Q480.23575763671874,180.7147596645508,480.3718916367188,180.77114466455077Q480.50802763671874,180.8275376645508,480.64903463671874,180.8703156645508Q480.79004063671874,180.91308566455078,480.93456063671874,180.94183366455078Q481.07908063671874,180.97058466455078,481.22572163671873,180.98503066455078Q481.3723636367188,180.9994696645508,481.51971463671873,180.9994696645508Q481.66706563671875,180.9994696645508,481.81370763671873,180.98503066455078Q481.9603476367187,180.97058466455078,482.1048666367187,180.94183366455078Q482.2493876367187,180.9130936645508,482.3903946367187,180.8703156645508Q482.53139963671873,180.82754166455078,482.66753363671876,180.77114866455076Q482.8036686367187,180.7147596645508,482.9336216367187,180.64530166455077Q483.06357363671873,180.57584366455077,483.18609063671875,180.4939766645508Q483.30860863671876,180.41211666455078,483.42251263671875,180.31863766455078Q483.53641663671874,180.22515866455078,483.64060963671875,180.12096366455077Q483.74480363671876,180.01677366455078,483.83828163671876,179.9028706645508Q483.93176063671876,179.78896366455078,484.01362363671876,179.66644266455077Q484.09548763671876,179.54392966455077,484.16494763671875,179.41397466455078Q484.23440863671874,179.28402366455077,484.29079663671877,179.1478846645508Q484.34718663671873,179.0117496645508,484.38996163671874,178.8707426645508Q484.43273563671875,178.72973966455078,484.46148063671876,178.58522066455077Q484.49022863671877,178.44070466455076,484.50467163671874,178.2940596645508Q484.51911563671877,178.1474226645508,484.51911463671877,178.00006866455078L484.51971463671873,178.00006866455078L484.51971463671873,168.00006866455078L485.51971463671873,168.00006866455078L485.51971463671873,178.00006866455078L485.52031363671875,178.00006866455078Q485.52031363671875,178.1474226645508,485.5347556367187,178.2940596645508Q485.54919963671875,178.44070466455076,485.57794563671877,178.58522066455077Q485.6066936367188,178.72974366455077,485.6494676367187,178.87075066455077Q485.69223963671874,179.01175666455077,485.74862663671877,179.14788866455078Q485.80501763671873,179.28402666455077,485.8744776367188,179.41397866455077Q485.94393963671877,179.54392966455077,486.02580263671877,179.66644266455077Q486.10766563671876,179.78896366455078,486.20114563671876,179.90286666455077Q486.29462463671877,180.01677366455078,486.3988166367187,180.12096366455077Q486.50300963671873,180.22515866455078,486.6169146367188,180.3186336645508Q486.73081763671877,180.4121136645508,486.8533346367187,180.49397266455077Q486.97585263671874,180.57583966455078,487.10580663671874,180.64530166455077Q487.23575763671874,180.7147596645508,487.3718906367188,180.77114466455077Q487.50802563671874,180.8275376645508,487.64903263671874,180.8703156645508Q487.79003863671875,180.91308566455078,487.93455863671875,180.94183366455078Q488.07908063671874,180.97058466455078,488.2257236367187,180.98503066455078Q488.3723636367188,180.9994696645508,488.51971463671873,180.9994696645508Q488.66706463671875,180.9994696645508,488.81370763671873,180.98503066455078Q488.9603496367188,180.97058466455078,489.1048676367187,180.94183366455078Q489.2493896367188,180.9130936645508,489.3903956367187,180.8703156645508Q489.5314026367187,180.82754166455078,489.66753363671876,180.77114866455076Q489.8036686367187,180.7147596645508,489.9336226367187,180.64530166455077Q490.06357363671873,180.57584366455077,490.18609063671875,180.4939766645508Q490.30861063671875,180.41211666455078,490.42251563671874,180.31863766455078Q490.53641863671874,180.22515866455078,490.64060963671875,180.12096366455077Q490.74480463671875,180.01677366455078,490.83828163671876,179.9028706645508Q490.93175863671877,179.78896366455078,491.01362263671876,179.66644266455077Q491.09548763671876,179.54392966455077,491.16494763671875,179.41397466455078Q491.23440963671874,179.28402366455077,491.29079663671877,179.1478846645508Q491.34718663671873,179.0117496645508,491.38996163671874,178.8707426645508Q491.43273563671875,178.72973966455078,491.46147963671876,178.58522066455077Q491.49022863671877,178.44070466455076,491.50467263671874,178.2940596645508Q491.51911563671877,178.1474226645508,491.51911563671877,178.00006866455078L491.51971463671873,178.00006866455078L491.51971463671873,168.00006866455078L498.51971463671873,168.00006866455078L491.51971463671873,147.2611546645508L491.51971463671873,140.00006866455078L492.01971463671873,140.00006866455078L492.01971463671873,146.44050566455078Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><g><path d="M448.5004269804688,122.6700210571289Q448.5004269804688,122.8173127571289,448.4931979804687,122.9644274571289Q448.4859729804688,123.1115417571289,448.4715369804687,123.2581243571289Q448.45709798046875,123.40470695712891,448.43548598046874,123.5504035571289Q448.41387198046874,123.69610115712891,448.38513798046876,123.8405628571289Q448.3564029804688,123.9850244571289,448.32061398046875,124.1279025571289Q448.28482398046873,124.27077965712891,448.24206898046873,124.4117293571289Q448.19931398046873,124.55267815712891,448.1496929804687,124.6913595571289Q448.10007098046873,124.8300409571289,448.04370298046877,124.9661207571289Q447.98733698046874,125.10220055712891,447.92436198046875,125.23535155712891Q447.86138698046875,125.3685016571289,447.79195598046874,125.49840165712891Q447.72252298046874,125.6283016571289,447.64679698046876,125.7546377571289Q447.5710749804688,125.88097385712891,447.48924298046876,126.0034418571289Q447.40741398046873,126.1259107571289,447.31967198046874,126.2442159571289Q447.23192998046875,126.36252215712891,447.13849098046876,126.4763803571289Q447.0450499804688,126.59023765712891,446.94613498046874,126.69937305712891Q446.84721798046877,126.8085100571289,446.74306698046877,126.9126610571289Q446.63891598046877,127.0168110571289,446.52977898046873,127.11572705712891Q446.42064398046875,127.21464205712891,446.30678698046876,127.30808305712891Q446.19292798046877,127.40152405712891,446.07462298046875,127.4892640571289Q445.95631598046873,127.57700605712891,445.83384698046876,127.6588370571289Q445.71137798046874,127.7406680571289,445.58504198046876,127.81639205712891Q445.4587059804687,127.8921150571289,445.32880698046876,127.96154805712891Q445.19890598046874,128.0309810571289,445.06575598046874,128.0939560571289Q444.93260598046874,128.1569310571289,444.79652598046874,128.2132970571289Q444.66044598046875,128.2696630571289,444.52176498046873,128.3192840571289Q444.38308298046877,128.3689060571289,444.24213398046874,128.41166305712892Q444.10118498046876,128.45441805712892,443.95830698046876,128.4902080571289Q443.81542998046876,128.5259960571289,443.67096798046873,128.55473105712892Q443.52650598046876,128.5834670571289,443.38080998046877,128.6050790571289Q443.2351129804687,128.6266920571289,443.08853098046876,128.6411290571289Q442.94194798046874,128.6555660571289,442.79483298046875,128.6627940571289Q442.64771798046877,128.6700210571289,442.5004269804688,128.6700210571289Q442.3531349804687,128.6700210571289,442.20601998046874,128.6627930571289Q442.05890698046875,128.6555660571289,441.9123249804687,128.6411290571289Q441.76574098046876,128.6266920571289,441.6200439804687,128.6050800571289Q441.47434598046874,128.5834670571289,441.32988498046876,128.55473105712892Q441.18542298046873,128.5259960571289,441.04254498046873,128.4902080571289Q440.89966798046873,128.45441805712892,440.75871898046876,128.41166305712892Q440.61776928046874,128.3689060571289,440.4790877804688,128.3192840571289Q440.34040548046875,128.2696630571289,440.20432568046874,128.2132970571289Q440.06824588046874,128.1569310571289,439.93509578046877,128.0939560571289Q439.80194668046875,128.0309810571289,439.6720466804687,127.96154805712891Q439.54214668046876,127.8921150571289,439.4158096804687,127.81639105712891Q439.2894735804687,127.7406680571289,439.16700458046876,127.6588370571289Q439.04453658046873,127.57700605712891,438.92623048046875,127.4892650571289Q438.80792518046877,127.40152405712891,438.69406798046873,127.30808305712891Q438.58020978046875,127.21464305712891,438.47107318046875,127.1157280571289Q438.36193708046875,127.0168130571289,438.25778578046874,126.9126610571289Q438.1536349804687,126.80851105712891,438.05471948046875,126.6993750571289Q437.9558047804687,126.59023955712891,437.86236378046874,126.4763822571289Q437.76892278046876,126.36252405712891,437.68118098046875,126.2442178571289Q437.5934390804687,126.1259117571289,437.51160858046876,126.00344275712891Q437.42977758046874,125.88097385712891,437.35405448046873,125.7546377571289Q437.27833178046876,125.6283016571289,437.20889948046874,125.49840255712891Q437.13946628046875,125.3685016571289,437.0764908804687,125.23535155712891Q437.01351548046875,125.1022014571289,436.95714948046873,124.96612165712891Q436.9007835804687,124.8300418571289,436.85116288046873,124.69136045712891Q436.80154178046877,124.5526785571289,436.75878528046877,124.4117298571289Q436.71602868046875,124.2707800571289,436.68023968046873,124.1279020571289Q436.64445018046877,123.9850244571289,436.61571498046874,123.8405628571289Q436.58697988046873,123.69610115712891,436.56536818046874,123.5504040571289Q436.54375558046877,123.40470695712891,436.52931878046877,123.2581243571289Q436.51488158046874,123.1115417571289,436.50765418046876,122.96442695712891Q436.5004272804687,122.8173127571289,436.5004272804687,122.6700210571289Q436.5004272804687,122.5227289571289,436.50765468046876,122.37561415712891Q436.51488208046874,122.22850035712891,436.52931928046877,122.0819177571289Q436.54375648046874,121.9353351571289,436.56536818046874,121.78963755712891Q436.58698038046873,121.64393995712891,436.61571548046874,121.49947835712891Q436.64445068046876,121.35501675712891,436.68023968046873,121.2121391571289Q436.71602868046875,121.06926205712891,436.75878528046877,120.92831275712891Q436.80154178046877,120.7873630571289,436.85116248046876,120.6486816571289Q436.9007835804687,120.50999995712891,436.95714948046873,120.37392015712891Q437.01351548046875,120.23784065712891,437.0764908804687,120.1046903571289Q437.13946628046875,119.97154025712891,437.20889898046875,119.8416404571289Q437.27833178046876,119.71174075712891,437.35405448046873,119.58540435712891Q437.42977758046874,119.4590680571289,437.51160858046876,119.3365993571289Q437.5934390804687,119.21413085712891,437.68118098046875,119.09582495712891Q437.76892278046876,118.9775190571289,437.86236378046874,118.86366125712891Q437.9558047804687,118.7498030571289,438.05471948046875,118.6406671571289Q438.1536349804687,118.53153135712891,438.25778578046874,118.42738035712891Q438.36193708046875,118.32322935712891,438.47107318046875,118.2243143571289Q438.58020878046875,118.1253992571289,438.69406698046873,118.0319583571289Q438.80792428046874,117.9385173571289,438.92623048046875,117.85077585712891Q439.04453658046873,117.7630340571289,439.16700458046876,117.6812032571289Q439.2894735804687,117.59937238712891,439.4158096804687,117.52364927712891Q439.54214668046876,117.44792628712891,439.6720466804687,117.3784934271289Q439.80194668046875,117.3090605771289,439.93509578046877,117.2460852871289Q440.06824588046874,117.1831099371289,440.20432568046874,117.1267438271289Q440.34040548046875,117.07037770712891,440.47908688046874,117.0207566571289Q440.61776928046874,116.9711355571289,440.75871898046876,116.92837902712891Q440.89966798046873,116.8856224971289,441.04254498046873,116.8498335171289Q441.18542298046873,116.8140445471289,441.32988498046876,116.78530935712891Q441.47434598046874,116.75657416912891,441.6200439804687,116.73496199412891Q441.76574098046876,116.71334980812891,441.9123239804687,116.69891269512891Q442.05890698046875,116.68447558112891,442.20602098046874,116.6772483191289Q442.3531349804687,116.6700210571289,442.5004269804688,116.6700210571289Q442.64771798046877,116.6700210571289,442.79483398046875,116.6772483191289Q442.94194798046874,116.68447558112891,443.08853098046876,116.69891269512891Q443.2351129804687,116.71334980812891,443.38080998046877,116.73496198612891Q443.52650598046876,116.75657416912891,443.67096798046873,116.78530935712891Q443.81542998046876,116.8140445471289,443.95830698046876,116.8498335171289Q444.10118498046876,116.8856224971289,444.24213398046874,116.92837902712891Q444.38308298046877,116.9711355571289,444.52176498046873,117.0207566271289Q444.66044598046875,117.07037770712891,444.79652598046874,117.1267438271289Q444.93260598046874,117.1831099371289,445.06575598046874,117.2460852871289Q445.19890598046874,117.30906063712891,445.32880698046876,117.3784934871289Q445.4587059804687,117.44792634712891,445.58504298046876,117.52364945712891Q445.71137798046874,117.5993725071289,445.83384698046876,117.68120335712891Q445.95631598046873,117.7630343571289,446.07462298046875,117.85077585712891Q446.19292798046877,117.93851745712891,446.30678798046875,118.0319583571289Q446.42064498046875,118.1253992571289,446.52977898046873,118.22431425712891Q446.63891598046877,118.32322935712891,446.74306698046877,118.42738035712891Q446.84721798046877,118.53153135712891,446.94613498046874,118.6406671571289Q447.0450499804688,118.7498030571289,447.13849098046876,118.86366125712891Q447.23192998046875,118.9775190571289,447.31967198046874,119.09582495712891Q447.40741398046873,119.21413085712891,447.48924398046876,119.3365993571289Q447.5710749804688,119.4590680571289,447.64680098046875,119.58540435712891Q447.72252298046874,119.71174095712891,447.79195598046874,119.8416409571289Q447.86138698046875,119.97154045712891,447.92436198046875,120.1046905571289Q447.98733698046874,120.23784065712891,448.04370298046877,120.37392015712891Q448.10007098046873,120.50999995712891,448.1496929804687,120.6486816571289Q448.19931398046873,120.7873630571289,448.24206898046873,120.92831275712891Q448.2848259804687,121.06926205712891,448.32061598046874,121.2121395571289Q448.3564029804688,121.35501715712891,448.38513898046875,121.4994788571289Q448.41387598046873,121.64393995712891,448.43548598046874,121.78963755712891Q448.45709998046874,121.9353351571289,448.4715369804687,122.0819177571289Q448.4859729804688,122.22850035712891,448.4931979804687,122.37561415712891Q448.5004269804688,122.5227289571289,448.5004269804688,122.6700210571289ZM449.67010498046875,140.6700210571289L449.67010498046875,157.0099870571289L449.67060498046874,157.0099870571289Q449.67060498046874,157.1327820571289,449.68263998046876,157.2549820571289Q449.6946769804687,157.3771820571289,449.71863198046873,157.4976120571289Q449.7425879804687,157.6180460571289,449.7782329804688,157.7355500571289Q449.81387698046876,157.85305805712892,449.86086698046876,157.9664990571289Q449.90785798046875,158.07994805712892,449.96574198046875,158.1882400571289Q450.02362398046876,158.2965320571289,450.09184498046875,158.39862805712892Q450.16006498046875,158.50073205712891,450.23796498046875,158.59565005712892Q450.31586498046875,158.6905750571289,450.4026909804688,158.7773970571289Q450.48951898046874,158.86422705712891,450.58443798046875,158.9421230571289Q450.67935898046875,159.0200190571289,450.78145598046876,159.08824205712892Q450.88355598046877,159.15646405712891,450.9918479804688,159.21434805712892Q451.1001429804688,159.27223205712892,451.21358698046873,159.3192210571289Q451.32703398046874,159.3662150571289,451.44453798046874,159.40185905712892Q451.56204398046873,159.4375040571289,451.6824759804688,159.4614560571289Q451.80290998046877,159.4854130571289,451.92510998046873,159.4974480571289Q452.04731398046874,159.50948705712892,452.17010498046875,159.50948705712892Q452.29289798046875,159.50948705712892,452.41509998046877,159.4974520571289Q452.53729998046873,159.4854130571289,452.6577319804687,159.4614560571289Q452.77816798046877,159.4375040571289,452.89567198046876,159.40185905712892Q453.01317598046876,159.3662150571289,453.1266189804687,159.3192210571289Q453.2400669804687,159.27223205712892,453.34835998046873,159.21434805712892Q453.45665398046873,159.15646405712891,453.55874998046875,159.08824205712892Q453.66085098046875,159.0200190571289,453.75577198046875,158.9421230571289Q453.85069298046875,158.86422705712891,453.93751698046873,158.7773970571289Q454.02434498046875,158.6905750571289,454.10224298046876,158.59565005712892Q454.18014098046876,158.50073205712891,454.24836198046876,158.39862805712892Q454.31658198046875,158.2965320571289,454.37446598046876,158.1882400571289Q454.43234998046876,158.07994805712892,454.47933998046875,157.9664990571289Q454.52633298046874,157.85305805712892,454.5619769804687,157.7355500571289Q454.59762598046876,157.6180460571289,454.62157798046877,157.4976120571289Q454.64553498046877,157.3771820571289,454.65756998046874,157.2549820571289Q454.66960498046876,157.1327820571289,454.66960498046876,157.0099870571289L454.67010498046875,157.0099870571289L454.67010498046875,135.0099870571289Q454.67010498046875,133.14602805712892,453.35208498046876,131.8280070571289Q452.03406498046877,130.5099870571289,450.17010498046875,130.5099870571289L435.17010498046875,130.5099870571289Q433.30614428046874,130.5099870571289,431.98812448046874,131.8280070571289Q430.67010498046875,133.14602705712892,430.67010498046875,135.0099870571289L430.67010498046875,157.0099870571289L430.6706049442287,157.0099870571289Q430.6706049442287,157.1327820571289,430.68264071846875,157.2549820571289Q430.6946764924688,157.3771820571289,430.71863212846876,157.4976120571289Q430.74258776746876,157.6180460571289,430.7782325604687,157.7355500571289Q430.8138773604687,157.85305805712892,430.86086802046873,157.9664990571289Q430.9078587304688,158.07994805712892,430.96574271046876,158.1882400571289Q431.0236267404687,158.2965320571289,431.09184658046877,158.39862805712892Q431.16006651046877,158.50073205712891,431.23796534046875,158.59565005712892Q431.3158640904687,158.6905750571289,431.4026914804688,158.7773970571289Q431.48951900046876,158.86422705712891,431.58443892046876,158.9421230571289Q431.6793588804687,159.0200190571289,431.7814570804687,159.08824205712892Q431.88355538046875,159.15646405712891,431.99184878046873,159.21434805712892Q432.10014208046874,159.27223205712892,432.21358748046873,159.3192210571289Q432.32703318046873,159.3662150571289,432.44453838046877,159.40185905712892Q432.56204338046877,159.4375040571289,432.6824764804687,159.4614560571289Q432.80290988046875,159.4854130571289,432.92511128046874,159.4974480571289Q433.04731278046876,159.50948705712892,433.17010498046875,159.50948705712892Q433.29289768046874,159.50948705712892,433.41509888046875,159.4974520571289Q433.53730008046875,159.4854130571289,433.6577329804687,159.4614560571289Q433.7781662804687,159.4375040571289,433.89567138046874,159.40185905712892Q434.01317648046876,159.3662150571289,434.12662168046876,159.3192210571289Q434.2400674804687,159.27223205712892,434.3483609804687,159.21434805712892Q434.45665408046875,159.15646405712891,434.55875228046875,159.08824205712892Q434.66085098046875,159.0200190571289,434.75577068046874,158.9421230571289Q434.85069088046873,158.86422705712891,434.93751808046875,158.7773970571289Q435.0243463804687,158.6905750571289,435.10224488046873,158.59565005712892Q435.18014338046873,158.50073205712891,435.24836298046876,158.39862805712892Q435.31658318046874,158.2965320571289,435.37446688046873,158.1882400571289Q435.4323510804688,158.07994805712892,435.47934148046875,157.9664990571289Q435.5263323804688,157.85305805712892,435.56197738046876,157.7355500571289Q435.59762188046875,157.6180460571289,435.6215777804687,157.4976120571289Q435.64553358046874,157.3771820571289,435.6575693804688,157.2549820571289Q435.6696052804688,157.1327820571289,435.6696052804688,157.0099870571289L435.67010498046875,157.0099870571289L435.67010498046875,140.6700210571289L436.17010498046875,140.6700210571289L436.17010498046875,158.0099870571289L436.1801147804687,158.0099870571289L436.1801147804687,177.6700210571289L436.18071458046876,177.6700210571289Q436.18071458046876,177.8173750571289,436.19515798046876,177.9640120571289Q436.20960048046874,178.1106570571289,436.23834708046877,178.2551730571289Q436.26709418046875,178.3996960571289,436.30986738046875,178.5407030571289Q436.35264108046874,178.6817090571289,436.40902948046875,178.8178410571289Q436.4654187804687,178.9539790571289,436.53487968046875,179.0839310571289Q436.6043405804688,179.2138820571289,436.68620398046875,179.3363950571289Q436.76806828046875,179.4589160571289,436.86154648046875,179.5728190571289Q436.95502568046874,179.6867260571289,437.05921838046874,179.7909160571289Q437.16341158046873,179.8951110571289,437.2773155804687,179.9885860571289Q437.39121918046874,180.0820660571289,437.51373668046875,180.1639250571289Q437.63625528046873,180.2457920571289,437.76620718046877,180.3152540571289Q437.89615918046877,180.38471205712892,438.03229328046876,180.4410970571289Q438.16842838046875,180.4974900571289,438.30943488046876,180.5402680571289Q438.45044138046876,180.5830380571289,438.5949601804688,180.6117860571289Q438.7394809804687,180.6405370571289,438.8861217804687,180.6549830571289Q439.03276448046876,180.6694220571289,439.1801147804687,180.6694220571289Q439.3274669804687,180.6694220571289,439.4741077804687,180.6549830571289Q439.62074948046876,180.6405370571289,439.7652682804688,180.6117860571289Q439.90978818046875,180.5830460571289,440.05079458046873,180.5402680571289Q440.19180008046874,180.4974940571289,440.32793428046875,180.4411010571289Q440.46406938046874,180.38471205712892,440.5940217804688,180.3152540571289Q440.72397398046877,180.2457960571289,440.84649098046873,180.1639290571289Q440.96900898046874,180.0820690571289,441.08291298046873,179.9885900571289Q441.1968169804687,179.8951110571289,441.30100998046873,179.7909160571289Q441.40520298046874,179.6867260571289,441.49868098046875,179.57282305712891Q441.59215998046875,179.4589160571289,441.67402398046875,179.3363950571289Q441.75588798046874,179.2138820571289,441.82534798046873,179.0839270571289Q441.8948099804687,178.9539760571289,441.95119798046875,178.8178370571289Q442.0075869804688,178.68170205712892,442.0503619804688,178.54069505712891Q442.09313598046873,178.3996920571289,442.12188198046874,178.2551730571289Q442.15062898046875,178.1106570571289,442.1650719804687,177.9640120571289Q442.17951498046875,177.8173750571289,442.17951498046875,177.6700210571289L442.1801149804688,177.6700210571289L442.1801149804688,158.0099870571289L443.1801149804688,158.0099870571289L443.1801149804688,177.6700210571289L443.18071498046874,177.6700210571289Q443.18071498046874,177.8173750571289,443.19515698046877,177.9640120571289Q443.20959998046874,178.1106570571289,443.23834598046875,178.2551730571289Q443.26709398046876,178.3996960571289,443.30986698046877,178.5407030571289Q443.3526399804687,178.6817090571289,443.40902798046875,178.8178410571289Q443.46541798046877,178.9539790571289,443.53487898046876,179.0839310571289Q443.60433898046875,179.2138820571289,443.68620198046875,179.3363950571289Q443.76806598046875,179.4589160571289,443.86154598046875,179.5728190571289Q443.95502498046875,179.6867260571289,444.05921698046876,179.7909160571289Q444.16340998046877,179.8951110571289,444.27731398046876,179.9885860571289Q444.39121798046875,180.0820660571289,444.51373498046877,180.1639250571289Q444.6362529804687,180.2457920571289,444.7662059804687,180.3152540571289Q444.89615798046873,180.38471205712892,445.03229198046876,180.4410970571289Q445.1684279804688,180.4974900571289,445.3094349804687,180.5402680571289Q445.4504409804687,180.5830380571289,445.59495998046873,180.6117860571289Q445.7394809804687,180.6405370571289,445.88612298046877,180.6549830571289Q446.03276398046876,180.6694220571289,446.1801149804688,180.6694220571289Q446.32746598046873,180.6694220571289,446.4741079804688,180.6549830571289Q446.62074898046876,180.6405370571289,446.76526798046876,180.6117860571289Q446.90978798046876,180.5830460571289,447.05079298046877,180.5402680571289Q447.1917989804688,180.4974940571289,447.32793398046874,180.4411010571289Q447.46406898046877,180.38471205712892,447.59402098046877,180.3152540571289Q447.7239719804688,180.2457960571289,447.84649098046873,180.1639290571289Q447.96900898046874,180.0820690571289,448.08291398046873,179.9885900571289Q448.1968189804687,179.8951110571289,448.30100998046873,179.7909160571289Q448.40520498046874,179.6867260571289,448.49868198046875,179.57282305712891Q448.59215898046875,179.4589160571289,448.67402298046875,179.3363950571289Q448.75588798046874,179.2138820571289,448.82534798046873,179.0839270571289Q448.8948099804687,178.9539760571289,448.95119698046875,178.8178370571289Q449.0075869804688,178.68170205712892,449.0503599804687,178.54069505712891Q449.09313598046873,178.3996920571289,449.12188198046874,178.2551730571289Q449.15063098046875,178.1106570571289,449.1650729804687,177.9640120571289Q449.17951598046875,177.8173750571289,449.17951598046875,177.6700210571289L449.1801149804688,177.6700210571289L449.1801149804688,142.6700210571289L449.17010498046875,142.6700210571289L449.17010498046875,140.6700210571289L449.67010498046875,140.6700210571289Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><g><path d="M462.520206592041,158.00003814697266Q462.63067459204103,158.00003814697266,462.741010592041,157.99461744697265Q462.851346592041,157.98919674697265,462.961283592041,157.97836974697265Q463.071220592041,157.96754164697265,463.180493592041,157.95133204697265Q463.289766592041,157.93512344697265,463.398112592041,157.91357134697265Q463.50645859204104,157.89201924697267,463.613617592041,157.86517814697265Q463.72077559204104,157.83833694697265,463.826487592041,157.80626964697265Q463.932199592041,157.77420234697266,464.036209592041,157.73698614697267Q464.14022159204103,157.69976994697265,464.242280592041,157.65749554697265Q464.344341592041,157.61522004697267,464.444203592041,157.56798834697267Q464.544065592041,157.52075764697267,464.641490592041,157.46868324697266Q464.738915592041,157.41660884697265,464.833667592041,157.35981564697266Q464.928419592041,157.30302424697265,465.020271592041,157.24165054697266Q465.11212359204103,157.18027684697265,465.20085259204103,157.11447044697266Q465.28958259204103,157.04866504697264,465.37497659204104,156.97858424697264Q465.460369592041,156.90850354697267,465.542220592041,156.83431724697266Q465.624072592041,156.76013084697266,465.702186592041,156.68201824697266Q465.78030059204104,156.60390474697266,465.854485592041,156.52205324697266Q465.92867259204104,156.44020124697266,465.998753592041,156.35480784697265Q466.068834592041,156.26941394697266,466.134639592041,156.18068454697266Q466.20044659204103,156.09195514697265,466.26181859204104,156.00010394697264Q466.32319259204104,155.90825274697266,466.379983592041,155.81350044697265Q466.43677759204104,155.71874804697265,466.488851592041,155.62132314697266Q466.540925592041,155.52389814697267,466.588157592041,155.42403554697265Q466.635389592041,155.32417294697265,466.67766359204103,155.22211264697265Q466.719938592041,155.12005284697267,466.757154592041,155.01604174697266Q466.794369592041,154.91203114697265,466.82643759204103,154.80631924697266Q466.858505592041,154.70060734697265,466.885346592041,154.59344864697266Q466.912187592041,154.48628994697265,466.93373859204104,154.37794394697266Q466.955290592041,154.26959804697265,466.971500592041,154.16032504697264Q466.987710592041,154.05105204697264,466.99853859204103,153.94111534697265Q467.00936659204103,153.83117864697266,467.014787592041,153.72084284697266Q467.020206592041,153.61050704697266,467.020206592041,153.50003814697266Q467.020206592041,153.38956924697266,467.014786592041,153.27923394697265Q467.00936559204104,153.16889764697265,466.99853759204103,153.05896094697266Q466.987709592041,152.94902394697266,466.971500592041,152.83975104697265Q466.955290592041,152.73047784697266,466.93373859204104,152.62213154697267Q466.912187592041,152.51378534697267,466.885345592041,152.40662714697265Q466.858504592041,152.29946894697267,466.82643659204103,152.19375724697267Q466.794368592041,152.08804514697266,466.757152592041,151.98403384697266Q466.719937592041,151.88002254697267,466.67766259204103,151.77796264697267Q466.635387592041,151.67590284697266,466.588156592041,151.57604004697265Q466.540925592041,151.47617764697264,466.488851592041,151.37875294697267Q466.43677759204104,151.28132794697265,466.379984592041,151.18657564697264Q466.32319259204104,151.09182334697266,466.26181859204104,150.99997184697267Q466.20044659204103,150.90812034697265,466.134639592041,150.81939114697266Q466.068834592041,150.73066174697266,465.998753592041,150.64526824697265Q465.92867259204104,150.55987474697267,465.854485592041,150.47802284697266Q465.78030059204104,150.39617084697267,465.702186592041,150.31805754697265Q465.624072592041,150.23994434697266,465.542220592041,150.16575804697266Q465.460369592041,150.09157184697267,465.37497559204104,150.02149114697266Q465.28958159204103,149.95141041697266,465.20085159204103,149.88560420697266Q465.11212359204103,149.81979799697265,465.020271592041,149.75842475697266Q464.928419592041,149.69705164697265,464.833667592041,149.64025932697265Q464.738916592041,149.58346700697265,464.641491592041,149.53139239697265Q464.544066592041,149.47931775697265,464.444203592041,149.43208622697264Q464.344341592041,149.38485476697267,464.242280592041,149.34258019697265Q464.14022159204103,149.30030560697264,464.036210592041,149.26308980697266Q463.932199592041,149.22587400697265,463.826487592041,149.19380661697267Q463.72077559204104,149.16173922697266,463.613616592041,149.13489749697266Q463.50645859204104,149.10805576697265,463.398112592041,149.08650436997266Q463.289766592041,149.06495297697265,463.180492592041,149.04874384397266Q463.071220592041,149.03253471097267,462.961284592041,149.02170687497266Q462.851346592041,149.01087903997265,462.741010592041,149.00545859337265Q462.63067459204103,149.00003814697266,462.520206592041,149.00003814697266Q462.40973659204104,149.00003814697266,462.299401592041,149.00545859337265Q462.189065592041,149.01087903997265,462.079129592041,149.02170687497266Q461.969192592041,149.03253471097267,461.859918592041,149.04874384397266Q461.750644592041,149.06495297697265,461.642298592041,149.08650436997266Q461.53395259204103,149.10805576697265,461.426793592041,149.13489749697266Q461.31963659204104,149.16173922697266,461.213924592041,149.19380661697267Q461.108211592041,149.22587400697265,461.00419999204104,149.26308983697265Q460.900189392041,149.30030560697264,460.798129992041,149.34258019697265Q460.696069692041,149.38485476697267,460.596208592041,149.43208625697267Q460.49634549204103,149.47931778697264,460.39892199204104,149.53139245697267Q460.301496492041,149.58346706697264,460.206744192041,149.64025938697264Q460.11199189204103,149.69705164697265,460.020139692041,149.75842481697265Q459.928288492041,149.81979799697265,459.83955959204104,149.88560414697267Q459.750829692041,149.95141035697264,459.665436792041,150.02149104697267Q459.580043792041,150.09157164697265,459.498190892041,150.16575804697266Q459.41633889204104,150.23994434697266,459.338225392041,150.31805754697265Q459.260111792041,150.39617084697267,459.185925492041,150.47802284697266Q459.111739192041,150.55987474697267,459.041659392041,150.64526824697265Q458.971577692041,150.73066174697266,458.90577129204104,150.81939104697267Q458.839964892041,150.90812034697265,458.77859209204104,150.99997184697267Q458.717218892041,151.09182314697264,458.660427092041,151.18657544697265Q458.603634392041,151.28132774697266,458.55155989204104,151.37875274697265Q458.499484992041,151.47617724697267,458.452253292041,151.57603974697267Q458.40502219204103,151.67590234697266,458.362747692041,151.77796244697265Q458.320472692041,151.88002224697266,458.283256992041,151.98403354697265Q458.246041792041,152.08804514697266,458.213974992041,152.19375724697267Q458.181907192041,152.29946894697267,458.155065492041,152.40662714697265Q458.12822339204104,152.51378534697267,458.106672292041,152.62213154697267Q458.085121192041,152.73047784697266,458.068911992041,152.83975104697265Q458.052702892041,152.94902424697267,458.041875392041,153.05896134697267Q458.031046892041,153.16889814697265,458.025627092041,153.27923394697265Q458.02020649204104,153.38956924697266,458.02020649204104,153.50003814697266Q458.02020649204104,153.61050704697266,458.025626692041,153.72084284697266Q458.031046892041,153.83117864697266,458.041875392041,153.94111584697265Q458.052702892041,154.05105204697264,458.068911992041,154.16032554697264Q458.085121192041,154.26959804697265,458.106672292041,154.37794444697266Q458.12822339204104,154.48629044697265,458.155065092041,154.59344864697266Q458.181906692041,154.70060734697265,458.213974492041,154.80631924697266Q458.246041792041,154.91203114697265,458.283257492041,155.01604224697266Q458.320473692041,155.12005324697265,458.362748192041,155.22211314697265Q458.405022592041,155.32417294697265,458.452254292041,155.42403604697265Q458.499485492041,155.52389864697267,458.55156039204104,155.62132354697266Q458.603634792041,155.71874804697265,458.660427092041,155.81350044697265Q458.717218892041,155.90825274697266,458.77859209204104,156.00010394697264Q458.839964892041,156.09195514697265,458.90577129204104,156.18068454697266Q458.971577692041,156.26941394697266,459.04165839204103,156.35480784697265Q459.111738192041,156.44020124697266,459.185925492041,156.52205324697266Q459.260111792041,156.60390474697266,459.338225392041,156.68201824697266Q459.41633889204104,156.76013084697266,459.498190892041,156.83431764697266Q459.580042792041,156.90850354697267,459.665435792041,156.97858474697264Q459.750829692041,157.04866504697264,459.83955859204104,157.11447144697266Q459.928288492041,157.18027684697265,460.020139692041,157.24165054697266Q460.11199189204103,157.30302424697265,460.206744192041,157.35981564697266Q460.301496492041,157.41660884697265,460.39892099204104,157.46868324697266Q460.49634549204103,157.52075764697267,460.596208592041,157.56798834697267Q460.696069692041,157.61522004697267,460.798129992041,157.65749554697265Q460.900189392041,157.69976994697265,461.004200892041,157.73698614697267Q461.108211592041,157.77420234697266,461.213924592041,157.80626964697265Q461.31963659204104,157.83833694697265,461.426794592041,157.86517904697266Q461.53395259204103,157.89202024697266,461.642298592041,157.91357234697267Q461.750644592041,157.93512344697265,461.859918592041,157.95133204697265Q461.969192592041,157.96754164697265,462.079129592041,157.97836974697265Q462.189065592041,157.98919674697265,462.299402592041,157.99461744697265Q462.40973659204104,158.00003814697266,462.520206592041,158.00003814697266ZM451.532672282041,156.33658934697266Q451.41002399204103,156.20010904697267,451.314263102041,156.04358574697267Q451.218502252041,155.88706254697266,451.152827392041,155.71572494697267Q451.087152563041,155.54438784697265,451.05375741004104,155.36395934697265Q451.020362257957,155.18353124697265,451.020362257957,155.00003814697266Q451.020362257957,154.90180444697265,451.02999087794103,154.80404374697267Q451.039619498041,154.70628264697265,451.058784008041,154.60993574697267Q451.077948518041,154.51358984697265,451.106464356041,154.41958524697264Q451.134980202041,154.32558154697264,451.17257273204103,154.23482414697264Q451.21016529204104,154.14406774697267,451.256472502041,154.05743314697264Q451.302779702041,153.97079844697265,451.357355592041,153.88911964697266Q451.411931512041,153.80744174697264,451.47425055204104,153.73150534697265Q451.536569592041,153.65556954697266,451.606031542041,153.58610724697266Q451.675493482041,153.51664544697266,451.751429442041,153.45432664697265Q451.827365342041,153.39200784697266,451.909043912041,153.33743194697266Q451.990722532041,153.28285594697266,452.07735729204103,153.23654894697265Q452.163991892041,153.19024134697267,452.254748392041,153.15264844697265Q452.345504892041,153.11505604697265,452.439508992041,153.08654024697265Q452.533513092041,153.05802444697267,452.62985959204104,153.03885984697266Q452.726206192041,153.01969524697265,452.82396719204104,153.01006694697264Q452.921728392041,153.00043864697267,453.01996229204104,153.00043824697266Q453.23037389204103,153.00043824697266,453.436176992041,153.04423524697265Q453.64197989204104,153.08803224697266,453.83415909204103,153.17370794697266Q454.026338092041,153.25938324697265,454.196474592041,153.38318394697265Q454.366610992041,153.50698424697265,454.507252192041,153.66348694697265L454.507549792041,153.66321944697265L459.30347539204104,159.00003814697266L466.07726559204104,159.00003814697266L470.48437159204104,153.71864894697265L470.484678592041,153.71890544697266Q470.62542759204104,153.55023384697265,470.79943859204104,153.41614384697266Q470.973449592041,153.28205294697267,471.172424592041,153.18894004697265Q471.37139559204104,153.09582714697265,471.585838592041,153.04813284697266Q471.800277592041,153.00043824697266,472.019962592041,153.00043824697266Q472.11819659204104,153.00043864697267,472.21595759204104,153.01006694697264Q472.31371659204103,153.01969574697264,472.410062592041,153.03886034697265Q472.506410592041,153.05802484697264,472.60041459204103,153.08654074697264Q472.694419592041,153.11505604697265,472.785173592041,153.15264844697265Q472.875930592041,153.19024134697267,472.962566592041,153.23654894697265Q473.049201592041,153.28285594697266,473.13087859204103,153.33743144697266Q473.21255859204103,153.39200784697266,473.288494592041,153.45432664697265Q473.364429592041,153.51664544697266,473.433891592041,153.58610724697266Q473.50335359204104,153.65556954697266,473.56567359204104,153.73150534697265Q473.62799259204104,153.80744174697264,473.68256759204104,153.88911964697266Q473.73714459204103,153.97079844697265,473.783450592041,154.05743314697264Q473.829757592041,154.14406774697267,473.867349592041,154.23482414697264Q473.90494359204104,154.32558154697264,473.933460592041,154.41958524697264Q473.96197559204103,154.51358934697265,473.981138592041,154.60993524697267Q474.000305592041,154.70628214697265,474.009933592041,154.80404324697267Q474.01956359204104,154.90180444697265,474.019561592041,155.00003814697266Q474.01956559204103,155.35121584697265,473.899904592041,155.68137784697265Q473.780246592041,156.01153944697265,473.55524659204104,156.28117084697266L473.555553592041,156.28142734697266L467.479530592041,163.56281614697266Q467.26103059204104,163.82466414697265,467.020206592041,164.03880314697267L467.020206592041,179.00003814697266L467.019805592041,179.00003814697266Q467.019806592041,179.09827214697265,467.01017859204103,179.19603314697267Q467.000549592041,179.29379314697266,466.981384592041,179.39013814697265Q466.96222059204104,179.48648814697265,466.933704592041,179.58049014697266Q466.905187592041,179.67449614697267,466.86759359204103,179.76524914697265Q466.830001592041,179.85600614697265,466.783695592041,179.94264214697264Q466.73738859204104,180.02927614697265,466.682810592041,180.11095214697266Q466.628235592041,180.19263314697267,466.565916592041,180.26857014697265Q466.503597592041,180.34450514697266,466.434135592041,180.41396514697266Q466.364673592041,180.48342914697267,466.288737592041,180.54574814697264Q466.212800592041,180.60806614697265,466.13112259204104,180.66263914697265Q466.049444592041,180.71721614697265,465.962809592041,180.76352514697265Q465.876174592041,180.80983314697266,465.78541759204103,180.84742314697266Q465.694662592041,180.88501714697264,465.60065859204104,180.91353214697267Q465.506654592041,180.94204914697266,465.410306592041,180.96121214697266Q465.31396059204104,180.98037914697267,465.216201592041,180.99000914697265Q465.118440592041,180.99963714697265,465.020206592041,180.99963714697265Q464.921972592041,180.99963714697265,464.824211592041,180.99000914697265Q464.72644959204104,180.98037914697267,464.630102592041,180.96121214697266Q464.533756592041,180.94204914697266,464.43975259204103,180.91353414697267Q464.345748592041,180.88501714697264,464.254991592041,180.84742314697266Q464.164235592041,180.80983314697266,464.077600592041,180.76352514697265Q463.990965592041,180.71721614697265,463.90928659204104,180.66263914697265Q463.82760859204103,180.60806614697265,463.751674592041,180.54574814697264Q463.675738592041,180.48342914697267,463.606275592041,180.41396714697265Q463.536814592041,180.34450514697266,463.474495592041,180.26857014697265Q463.412176592041,180.19263414697267,463.357600592041,180.11095414697266Q463.303024592041,180.02927814697267,463.256717592041,179.94264214697264Q463.210410592041,179.85600614697265,463.17281759204104,179.76524714697265Q463.135225592041,179.67449614697267,463.106710592041,179.58049214697266Q463.07819359204103,179.48648814697265,463.059028592041,179.39013814697265Q463.039865592041,179.29379314697266,463.03023659204104,179.19603314697267Q463.020606592041,179.09827214697265,463.020606592041,179.00003814697266L463.020206592041,179.00003814697266L463.020206592041,173.00003814697266L462.020206592041,173.00003814697266L462.020206592041,179.00003814697266L462.019806592041,179.00003814697266Q462.019807592041,179.09827214697265,462.01017759204103,179.19603314697267Q462.000549592041,179.29379314697266,461.981383592041,179.39013814697265Q461.96221959204104,179.48648814697265,461.933702592041,179.58049014697266Q461.905187592041,179.67449614697267,461.86759459204103,179.76524914697265Q461.830002592041,179.85600614697265,461.783695592041,179.94264214697264Q461.73738859204104,180.02927614697265,461.682812592041,180.11095214697266Q461.628236592041,180.19263314697267,461.565917592041,180.26857014697265Q461.50359959204104,180.34450514697266,461.434137592041,180.41396514697266Q461.364675592041,180.48342914697267,461.288739592041,180.54574814697264Q461.21280259204104,180.60806614697265,461.13112359204104,180.66263914697265Q461.049446592041,180.71721614697265,460.962810492041,180.76352514697265Q460.876176792041,180.80983314697266,460.785419492041,180.84742314697266Q460.694663992041,180.88501714697264,460.600660292041,180.91353214697267Q460.506655692041,180.94204914697266,460.410308792041,180.96121214697266Q460.313962892041,180.98037914697267,460.21620179204103,180.99000914697265Q460.118440592041,180.99963714697265,460.02020649204104,180.99963714697265Q459.921972292041,180.99963714697265,459.824212092041,180.99000914697265Q459.72645089204104,180.98037914697267,459.630104092041,180.96121214697266Q459.53375819204103,180.94204914697266,459.43975259204103,180.91353414697267Q459.345748892041,180.88501714697264,459.25499149204103,180.84742314697266Q459.164236092041,180.80983314697266,459.077601392041,180.76352514697265Q458.99096629204104,180.71721614697265,458.909286992041,180.66263914697265Q458.82760859204103,180.60806614697265,458.751672792041,180.54574814697264Q458.675736892041,180.48342914697267,458.606274592041,180.41396714697265Q458.536812792041,180.34450514697266,458.474493992041,180.26857014697265Q458.412174692041,180.19263414697267,458.357598292041,180.11095414697266Q458.30302289204104,180.02927814697267,458.256715792041,179.94264214697264Q458.210408692041,179.85600614697265,458.17281579204104,179.76524714697265Q458.13522439204104,179.67449614697267,458.10670849204104,179.58049214697266Q458.078192692041,179.48648814697265,458.059027692041,179.39013814697265Q458.039863592041,179.29379314697266,458.030235292041,179.19603314697267Q458.020606492041,179.09827214697265,458.020606492041,179.00003814697266L458.02020649204104,179.00003814697266L458.02020649204104,163.55639814697267L451.532374862041,156.33685684697267L451.532672282041,156.33658934697266Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g></g></g></svg>\n',
  'mens-restroom':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-105.33 -105.33)"><g clip-path="url(#master_svgb_79_0768)"><g><path d="M153.84025547167968,122.66996002197266Q153.84025547167968,122.81725172197265,153.8330264716797,122.96436642197266Q153.82580147167968,123.11148072197265,153.8113654716797,123.25806332197266Q153.79692647167968,123.40464592197266,153.77531447167968,123.55034252197265Q153.75370047167968,123.69604012197266,153.7249664716797,123.84050182197265Q153.69623147167968,123.98496342197265,153.6604424716797,124.12784152197266Q153.6246524716797,124.27071862197266,153.5818974716797,124.41166832197266Q153.5391424716797,124.55261712197266,153.4895214716797,124.69129852197266Q153.4398994716797,124.82997992197265,153.3835314716797,124.96605972197266Q153.32716547167968,125.10213952197266,153.26419047167968,125.23529052197266Q153.2012154716797,125.36844062197265,153.13178447167968,125.49834062197266Q153.06235147167968,125.62824062197265,152.9866254716797,125.75457672197265Q152.9109034716797,125.88091282197266,152.8290714716797,126.00338082197266Q152.7472424716797,126.12584972197266,152.65950047167968,126.24415492197265Q152.5717584716797,126.36246112197266,152.4783194716797,126.47631932197265Q152.38487847167968,126.59017662197266,152.28596347167968,126.69931202197266Q152.18704647167968,126.80844902197265,152.08289547167968,126.91260002197265Q151.97874447167968,127.01675002197265,151.8696074716797,127.11566602197266Q151.7604724716797,127.21458102197266,151.6466154716797,127.30802202197266Q151.53275647167968,127.40146302197266,151.41445147167968,127.48920302197266Q151.2961444716797,127.57694502197266,151.1736754716797,127.65877602197266Q151.05120647167968,127.74060702197265,150.9248704716797,127.81633102197266Q150.7985344716797,127.89205402197265,150.6686354716797,127.96148702197266Q150.53873447167967,128.03092002197266,150.40558447167967,128.09389502197266Q150.27243447167967,128.15687002197265,150.13635447167968,128.21323602197265Q150.0002744716797,128.26960202197264,149.8615934716797,128.31922302197265Q149.72291147167968,128.36884502197265,149.58196247167967,128.41160202197267Q149.4410134716797,128.45435702197267,149.2981354716797,128.49014702197266Q149.1552584716797,128.52593502197266,149.0107964716797,128.55467002197267Q148.8663344716797,128.58340602197265,148.72063847167968,128.60501802197265Q148.5749414716797,128.62663102197266,148.4283594716797,128.64106802197264Q148.28177647167968,128.65550502197266,148.1346614716797,128.66273302197266Q147.98754647167968,128.66996002197266,147.84025547167968,128.66996002197266Q147.6929634716797,128.66996002197266,147.54584847167968,128.66273202197266Q147.3987354716797,128.65550502197266,147.2521534716797,128.64106802197264Q147.1055694716797,128.62663102197266,146.9598724716797,128.60501902197265Q146.81417447167968,128.58340602197265,146.6697134716797,128.55467002197267Q146.5252514716797,128.52593502197266,146.3823734716797,128.49014702197266Q146.2394964716797,128.45435702197267,146.0985474716797,128.41160202197267Q145.95759777167967,128.36884502197265,145.81891627167968,128.31922302197265Q145.68023397167968,128.26960202197264,145.54415417167968,128.21323602197265Q145.40807437167967,128.15687002197265,145.27492427167968,128.09389502197266Q145.14177517167968,128.03092002197266,145.0118751716797,127.96148702197266Q144.8819751716797,127.89205402197265,144.7556381716797,127.81633002197266Q144.6293020716797,127.74060702197265,144.5068330716797,127.65877602197266Q144.3843650716797,127.57694502197266,144.26605897167968,127.48920402197265Q144.14775367167968,127.40146302197266,144.0338964716797,127.30802202197266Q143.9200382716797,127.21458202197266,143.8109016716797,127.11566702197265Q143.7017655716797,127.01675202197265,143.59761427167967,126.91260002197265Q143.4934634716797,126.80845002197266,143.39454797167969,126.69931402197265Q143.2956332716797,126.59017852197266,143.20219227167968,126.47632122197265Q143.1087512716797,126.36246302197266,143.0210094716797,126.24415682197265Q142.9332675716797,126.12585072197265,142.8514370716797,126.00338172197266Q142.76960607167968,125.88091282197266,142.6938829716797,125.75457672197265Q142.6181602716797,125.62824062197265,142.54872797167968,125.49834152197266Q142.4792947716797,125.36844062197265,142.4163193716797,125.23529052197266Q142.3533439716797,125.10214042197265,142.2969779716797,124.96606062197266Q142.2406120716797,124.82998082197265,142.1909913716797,124.69129942197266Q142.14137027167968,124.55261752197265,142.09861377167968,124.41166882197265Q142.0558571716797,124.27071902197265,142.0200681716797,124.12784102197266Q141.98427867167968,123.98496342197265,141.95554347167968,123.84050182197265Q141.9268083716797,123.69604012197266,141.90519667167968,123.55034302197265Q141.88358407167968,123.40464592197266,141.86914727167968,123.25806332197266Q141.85471007167968,123.11148072197265,141.8474826716797,122.96436592197266Q141.8402557716797,122.81725172197265,141.8402557716797,122.66996002197266Q141.8402557716797,122.52266792197265,141.8474831716797,122.37555312197266Q141.85471057167968,122.22843932197266,141.86914777167968,122.08185672197266Q141.88358497167968,121.93527412197265,141.90519667167968,121.78957652197266Q141.9268088716797,121.64387892197266,141.95554397167967,121.49941732197266Q141.98427917167967,121.35495572197266,142.0200681716797,121.21207812197265Q142.0558571716797,121.06920102197266,142.09861377167968,120.92825172197266Q142.14137027167968,120.78730202197265,142.1909909716797,120.64862062197265Q142.2406120716797,120.50993892197266,142.2969779716797,120.37385912197266Q142.3533439716797,120.23777962197266,142.4163193716797,120.10462932197265Q142.4792947716797,119.97147922197266,142.54872747167968,119.84157942197265Q142.6181602716797,119.71167972197266,142.6938829716797,119.58534332197266Q142.76960607167968,119.45900702197265,142.8514370716797,119.33653832197265Q142.9332675716797,119.21406982197266,143.0210094716797,119.09576392197266Q143.1087512716797,118.97745802197265,143.20219227167968,118.86360022197266Q143.2956332716797,118.74974202197265,143.39454797167969,118.64060612197265Q143.4934634716797,118.53147032197266,143.59761427167967,118.42731932197266Q143.7017655716797,118.32316832197266,143.8109016716797,118.22425332197265Q143.9200372716797,118.12533822197265,144.0338954716797,118.03189732197265Q144.14775277167968,117.93845632197265,144.26605897167968,117.85071482197266Q144.3843650716797,117.76297302197266,144.5068330716797,117.68114222197265Q144.6293020716797,117.59931135197266,144.7556381716797,117.52358824197266Q144.8819751716797,117.44786525197266,145.0118751716797,117.37843239197265Q145.14177517167968,117.30899954197265,145.27492427167968,117.24602425197266Q145.40807437167967,117.18304890197265,145.54415417167968,117.12668279197266Q145.68023397167968,117.07031667197266,145.81891537167968,117.02069562197265Q145.95759777167967,116.97107452197265,146.0985474716797,116.92831799197266Q146.2394964716797,116.88556146197266,146.3823734716797,116.84977248197265Q146.5252514716797,116.81398351197265,146.6697134716797,116.78524832197266Q146.81417447167968,116.75651313397266,146.9598724716797,116.73490095897266Q147.1055694716797,116.71328877297266,147.2521524716797,116.69885165997266Q147.3987354716797,116.68441454597266,147.54584947167967,116.67718728397266Q147.6929634716797,116.66996002197266,147.84025547167968,116.66996002197266Q147.98754647167968,116.66996002197266,148.1346624716797,116.67718728397266Q148.28177647167968,116.68441454597266,148.4283594716797,116.69885165997266Q148.5749414716797,116.71328877297266,148.72063847167968,116.73490095097266Q148.8663344716797,116.75651313397266,149.0107964716797,116.78524832197266Q149.1552584716797,116.81398351197265,149.2981354716797,116.84977248197265Q149.4410134716797,116.88556146197266,149.58196247167967,116.92831799197266Q149.72291147167968,116.97107452197265,149.8615934716797,117.02069559197265Q150.0002744716797,117.07031667197266,150.13635447167968,117.12668279197266Q150.27243447167967,117.18304890197265,150.40558447167967,117.24602425197266Q150.53873447167967,117.30899960197266,150.6686354716797,117.37843245197266Q150.7985344716797,117.44786531197266,150.9248714716797,117.52358842197266Q151.05120647167968,117.59931147197265,151.1736754716797,117.68114232197266Q151.2961444716797,117.76297332197265,151.41445147167968,117.85071482197266Q151.53275647167968,117.93845642197266,151.6466164716797,118.03189732197265Q151.7604734716797,118.12533822197265,151.8696074716797,118.22425322197266Q151.97874447167968,118.32316832197266,152.08289547167968,118.42731932197266Q152.18704647167968,118.53147032197266,152.28596347167968,118.64060612197265Q152.38487847167968,118.74974202197265,152.4783194716797,118.86360022197266Q152.5717584716797,118.97745802197265,152.65950047167968,119.09576392197266Q152.7472424716797,119.21406982197266,152.8290724716797,119.33653832197265Q152.9109034716797,119.45900702197265,152.9866294716797,119.58534332197266Q153.06235147167968,119.71167992197266,153.13178447167968,119.84157992197265Q153.2012154716797,119.97147942197266,153.26419047167968,120.10462952197265Q153.32716547167968,120.23777962197266,153.3835314716797,120.37385912197266Q153.4398994716797,120.50993892197266,153.4895214716797,120.64862062197265Q153.5391424716797,120.78730202197265,153.5818974716797,120.92825172197266Q153.6246544716797,121.06920102197266,153.66044447167968,121.21207852197266Q153.69623147167968,121.35495612197266,153.7249674716797,121.49941782197266Q153.7537044716797,121.64387892197266,153.77531447167968,121.78957652197266Q153.79692847167968,121.93527412197265,153.8113654716797,122.08185672197266Q153.82580147167968,122.22843932197266,153.8330264716797,122.37555312197266Q153.84025547167968,122.52266792197265,153.84025547167968,122.66996002197266ZM155.0099334716797,140.66996002197266L155.0099334716797,157.00992602197266L155.01043347167968,157.00992602197266Q155.01043347167968,157.13272102197266,155.0224684716797,157.25492102197265Q155.0345054716797,157.37712102197264,155.0584604716797,157.49755102197264Q155.0824164716797,157.61798502197266,155.11806147167968,157.73548902197265Q155.1537054716797,157.85299702197267,155.2006954716797,157.96643802197266Q155.24768647167969,158.07988702197267,155.3055704716797,158.18817902197264Q155.3634524716797,158.29647102197265,155.4316734716797,158.39856702197267Q155.49989347167968,158.50067102197266,155.57779347167968,158.59558902197267Q155.65569347167968,158.69051402197266,155.74251947167969,158.77733602197264Q155.82934747167968,158.86416602197266,155.9242664716797,158.94206202197265Q156.0191874716797,159.01995802197266,156.1212844716797,159.08818102197267Q156.22338447167968,159.15640302197266,156.33167647167969,159.21428702197267Q156.43997147167968,159.27217102197267,156.5534154716797,159.31916002197266Q156.66686247167968,159.36615402197265,156.78436647167968,159.40179802197267Q156.9018724716797,159.43744302197265,157.0223044716797,159.46139502197266Q157.14273847167968,159.48535202197266,157.2649384716797,159.49738702197266Q157.38714247167968,159.50942602197267,157.5099334716797,159.50942602197267Q157.6327264716797,159.50942602197267,157.75492847167968,159.49739102197265Q157.8771284716797,159.48535202197266,157.9975604716797,159.46139502197266Q158.1179964716797,159.43744302197265,158.2355004716797,159.40179802197267Q158.3530044716797,159.36615402197265,158.4664474716797,159.31916002197266Q158.5798954716797,159.27217102197267,158.6881884716797,159.21428702197267Q158.7964824716797,159.15640302197266,158.89857847167968,159.08818102197267Q159.0006794716797,159.01995802197266,159.0956004716797,158.94206202197265Q159.1905214716797,158.86416602197266,159.2773454716797,158.77733602197264Q159.3641734716797,158.69051402197266,159.4420714716797,158.59558902197267Q159.5199694716797,158.50067102197266,159.5881904716797,158.39856702197267Q159.6564104716797,158.29647102197265,159.7142944716797,158.18817902197264Q159.7721784716797,158.07988702197267,159.8191684716797,157.96643802197266Q159.86616147167967,157.85299702197267,159.9018054716797,157.73548902197265Q159.9374544716797,157.61798502197266,159.96140647167968,157.49755102197264Q159.98536347167968,157.37712102197264,159.99739847167967,157.25492102197265Q160.0094334716797,157.13272102197266,160.0094334716797,157.00992602197266L160.0099334716797,157.00992602197266L160.0099334716797,135.00992602197266Q160.0099334716797,133.14596702197267,158.6919134716797,131.82794602197265Q157.37389347167968,130.50992602197266,155.5099334716797,130.50992602197266L140.5099334716797,130.50992602197266Q138.64597277167968,130.50992602197266,137.32795297167968,131.82794602197265Q136.0099334716797,133.14596602197267,136.0099334716797,135.00992602197266L136.0099334716797,157.00992602197266L136.0104334354397,157.00992602197266Q136.0104334354397,157.13272102197266,136.02246920967968,157.25492102197265Q136.03450498367968,157.37712102197264,136.0584606196797,157.49755102197264Q136.0824162586797,157.61798502197266,136.1180610516797,157.73548902197265Q136.1537058516797,157.85299702197267,136.2006965116797,157.96643802197266Q136.24768722167968,158.07988702197267,136.3055712016797,158.18817902197264Q136.3634552316797,158.29647102197265,136.43167507167968,158.39856702197267Q136.49989500167968,158.50067102197266,136.57779383167968,158.59558902197267Q136.6556925816797,158.69051402197266,136.74251997167968,158.77733602197264Q136.8293474916797,158.86416602197266,136.9242674116797,158.94206202197265Q137.0191873716797,159.01995802197266,137.1212855716797,159.08818102197267Q137.2233838716797,159.15640302197266,137.3316772716797,159.21428702197267Q137.43997057167968,159.27217102197267,137.5534159716797,159.31916002197266Q137.6668616716797,159.36615402197265,137.78436687167968,159.40179802197267Q137.90187187167967,159.43744302197265,138.0223049716797,159.46139502197266Q138.14273837167968,159.48535202197266,138.26493977167968,159.49738702197266Q138.3871412716797,159.50942602197267,138.5099334716797,159.50942602197267Q138.63272617167968,159.50942602197267,138.75492737167968,159.49739102197265Q138.8771285716797,159.48535202197266,138.9975614716797,159.46139502197266Q139.1179947716797,159.43744302197265,139.23549987167968,159.40179802197267Q139.3530049716797,159.36615402197265,139.4664501716797,159.31916002197266Q139.5798959716797,159.27217102197267,139.6881894716797,159.21428702197267Q139.7964825716797,159.15640302197266,139.8985807716797,159.08818102197267Q140.0006794716797,159.01995802197266,140.09559917167968,158.94206202197265Q140.1905193716797,158.86416602197266,140.2773465716797,158.77733602197264Q140.3641748716797,158.69051402197266,140.4420733716797,158.59558902197267Q140.5199718716797,158.50067102197266,140.5881914716797,158.39856702197267Q140.65641167167968,158.29647102197265,140.7142953716797,158.18817902197264Q140.7721795716797,158.07988702197267,140.81916997167968,157.96643802197266Q140.86616087167968,157.85299702197267,140.9018058716797,157.73548902197265Q140.9374503716797,157.61798502197266,140.9614062716797,157.49755102197264Q140.98536207167967,157.37712102197264,140.99739787167968,157.25492102197265Q141.00943377167968,157.13272102197266,141.00943377167968,157.00992602197266L141.0099334716797,157.00992602197266L141.0099334716797,140.66996002197266L141.5099334716797,140.66996002197266L141.5099334716797,158.00992602197266L141.5199432716797,158.00992602197266L141.5199432716797,177.66996002197266L141.5205430716797,177.66996002197266Q141.5205430716797,177.81731402197266,141.5349864716797,177.96395102197266Q141.54942897167967,178.11059602197264,141.57817557167968,178.25511202197265Q141.60692267167968,178.39963502197264,141.64969587167968,178.54064202197264Q141.69246957167968,178.68164802197265,141.74885797167968,178.81778002197265Q141.8052472716797,178.95391802197264,141.87470817167969,179.08387002197264Q141.94416907167968,179.21382102197265,142.02603247167968,179.33633402197265Q142.1078967716797,179.45885502197265,142.20137497167968,179.57275802197265Q142.29485417167967,179.68666502197266,142.3990468716797,179.79085502197265Q142.5032400716797,179.89505002197265,142.6171440716797,179.98852502197266Q142.73104767167968,180.08200502197266,142.8535651716797,180.16386402197264Q142.9760837716797,180.24573102197266,143.10603567167968,180.31519302197265Q143.23598767167968,180.38465102197267,143.3721217716797,180.44103602197265Q143.5082568716797,180.49742902197266,143.6492633716797,180.54020702197266Q143.7902698716797,180.58297702197265,143.93478867167968,180.61172502197266Q144.0793094716797,180.64047602197266,144.2259502716797,180.65492202197265Q144.3725929716797,180.66936102197266,144.5199432716797,180.66936102197266Q144.6672954716797,180.66936102197266,144.8139362716797,180.65492202197265Q144.9605779716797,180.64047602197266,145.10509677167968,180.61172502197266Q145.2496166716797,180.58298502197266,145.3906230716797,180.54020702197266Q145.53162857167968,180.49743302197265,145.6677627716797,180.44104002197264Q145.80389787167968,180.38465102197267,145.9338502716797,180.31519302197265Q146.06380247167968,180.24573502197265,146.1863194716797,180.16386802197266Q146.30883747167968,180.08200802197265,146.4227414716797,179.98852902197265Q146.5366454716797,179.89505002197265,146.6408384716797,179.79085502197265Q146.74503147167968,179.68666502197266,146.83850947167969,179.57276202197266Q146.9319884716797,179.45885502197265,147.01385247167968,179.33633402197265Q147.09571647167968,179.21382102197265,147.1651764716797,179.08386602197265Q147.2346384716797,178.95391502197265,147.2910264716797,178.81777602197266Q147.34741547167968,178.68164102197267,147.3901904716797,178.54063402197266Q147.4329644716797,178.39963102197265,147.46171047167968,178.25511202197265Q147.4904574716797,178.11059602197264,147.5049004716797,177.96395102197266Q147.5193434716797,177.81731402197266,147.5193434716797,177.66996002197266L147.51994347167968,177.66996002197266L147.51994347167968,158.00992602197266L148.51994347167968,158.00992602197266L148.51994347167968,177.66996002197266L148.52054347167967,177.66996002197266Q148.52054347167967,177.81731402197266,148.53498547167968,177.96395102197266Q148.54942847167968,178.11059602197264,148.5781744716797,178.25511202197265Q148.6069224716797,178.39963502197264,148.64969547167968,178.54064202197264Q148.6924684716797,178.68164802197265,148.7488564716797,178.81778002197265Q148.80524647167968,178.95391802197264,148.8747074716797,179.08387002197264Q148.9441674716797,179.21382102197265,149.0260304716797,179.33633402197265Q149.10789447167969,179.45885502197265,149.20137447167969,179.57275802197265Q149.2948534716797,179.68666502197266,149.3990454716797,179.79085502197265Q149.50323847167968,179.89505002197265,149.6171424716797,179.98852502197266Q149.7310464716797,180.08200502197266,149.85356347167968,180.16386402197264Q149.9760814716797,180.24573102197266,150.1060344716797,180.31519302197265Q150.2359864716797,180.38465102197267,150.3721204716797,180.44103602197265Q150.5082564716797,180.49742902197266,150.6492634716797,180.54020702197266Q150.7902694716797,180.58297702197265,150.9347884716797,180.61172502197266Q151.0793094716797,180.64047602197266,151.22595147167968,180.65492202197265Q151.3725924716797,180.66936102197266,151.51994347167968,180.66936102197266Q151.6672944716797,180.66936102197266,151.81393647167968,180.65492202197265Q151.9605774716797,180.64047602197266,152.1050964716797,180.61172502197266Q152.2496164716797,180.58298502197266,152.39062147167968,180.54020702197266Q152.53162747167968,180.49743302197265,152.66776247167968,180.44104002197264Q152.80389747167968,180.38465102197267,152.93384947167968,180.31519302197265Q153.06380047167968,180.24573502197265,153.1863194716797,180.16386802197266Q153.30883747167968,180.08200802197265,153.4227424716797,179.98852902197265Q153.5366474716797,179.89505002197265,153.64083847167967,179.79085502197265Q153.74503347167968,179.68666502197266,153.83851047167968,179.57276202197266Q153.9319874716797,179.45885502197265,154.0138514716797,179.33633402197265Q154.09571647167968,179.21382102197265,154.16517647167967,179.08386602197265Q154.2346384716797,178.95391502197265,154.2910254716797,178.81777602197266Q154.34741547167968,178.68164102197267,154.3901884716797,178.54063402197266Q154.4329644716797,178.39963102197265,154.46171047167968,178.25511202197265Q154.49045947167969,178.11059602197264,154.5049014716797,177.96395102197266Q154.5193444716797,177.81731402197266,154.5193444716797,177.66996002197266L154.51994347167968,177.66996002197266L154.51994347167968,142.66996002197266L154.5099334716797,142.66996002197266L154.5099334716797,140.66996002197266L155.0099334716797,140.66996002197266Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g></g></g></svg>\n',
  'nursing-room':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-105.33 -0)"><g clip-path="url(#master_svg1_79_1151)"><g><path d="M170.69763559667967,36.56086061015625Q170.69763559667967,36.75457001015625,170.6883425966797,36.94804761015625Q170.6790505966797,37.14152431015625,170.6604885966797,37.33430191015625Q170.64192159667968,37.52707861015625,170.6141315966797,37.71869281015625Q170.5863415966797,37.91030601015625,170.5493945966797,38.10029411015625Q170.5124475966797,38.290281310156246,170.4664265966797,38.47818661015625Q170.4204105966797,38.666091910156254,170.36543259667968,38.851461910156246Q170.31045559667967,39.03683091015625,170.2466525966797,39.21921691015625Q170.1828455966797,39.401603910156254,170.11036859667968,39.58056791015625Q170.03789159667969,39.75953291015625,169.9569165966797,39.93464491015625Q169.8759425966797,40.10975691015625,169.78666459667969,40.28059491015625Q169.69738759667968,40.45143091015625,169.60002159667968,40.61758191015625Q169.5026535966797,40.783732910156246,169.3974325966797,40.94479691015625Q169.2922135966797,41.10586091015625,169.1793915966797,41.26144991015625Q169.0665725966797,41.41703991015625,168.9464245966797,41.566780910156254Q168.8262745966797,41.71651991015625,168.6990885966797,41.86004991015625Q168.57189959667969,42.00357991015625,168.4379805966797,42.14055391015625Q168.30406159667967,42.277526910156254,168.1637305966797,42.40761491015625Q168.0234015966797,42.53770291015625,167.8770005966797,42.66059191015625Q167.7305985966797,42.78347991015625,167.57847759667968,42.89887191015625Q167.42635759667968,43.01426491015625,167.2688825966797,43.12188391015625Q167.1114085966797,43.229503910156254,166.94896359667968,43.32909091015625Q166.7865165966797,43.42867791015625,166.61948759667968,43.51999291015625Q166.45246159667968,43.61130691015625,166.28125159667968,43.69412891015625Q166.1100465966797,43.77695091015625,165.93506959667968,43.85107991015625Q165.7600955966797,43.92520991015625,165.58177559667968,43.99046891015625Q165.4034555966797,44.05572791015625,165.22221959667968,44.11195991015625Q165.0409835966797,44.16818991015625,164.85726959667969,44.215257910156254Q164.67355359667968,44.26232491015625,164.48780059667968,44.30011591015625Q164.3020475966797,44.33790691015625,164.1147075966797,44.36632991015625Q163.9273665966797,44.394753910156254,163.7388875966797,44.41374191015625Q163.5504075966797,44.43272791015625,163.36124659667968,44.44223391015625Q163.17208059667968,44.451737910156254,162.98269059667967,44.451737910156254Q162.79329859667968,44.451737910156254,162.6041355966797,44.44223291015625Q162.4149725966797,44.43272891015625,162.2264935966797,44.41374291015625Q162.0380135966797,44.39475491015625,161.85067359667968,44.36633191015625Q161.6633295966797,44.33790791015625,161.47757959667967,44.30011691015625Q161.2918265966797,44.26232491015625,161.1081105966797,44.215257910156254Q160.9243955966797,44.16818991015625,160.74315959667967,44.11195991015625Q160.5619215966797,44.05572791015625,160.38360259667968,43.99046891015625Q160.2052825966797,43.92520991015625,160.03030759667968,43.85107991015625Q159.85533359667969,43.77695091015625,159.68412559667968,43.69412891015625Q159.5129185966797,43.61130691015625,159.34589059667968,43.51999291015625Q159.1788615966797,43.42867791015625,159.01641559667968,43.32908991015625Q158.8539695966797,43.229503910156254,158.69649559667968,43.12188291015625Q158.5390235966797,43.01426291015625,158.3869035966797,42.89887091015625Q158.23478359667968,42.78347791015625,158.08838159667968,42.66059091015625Q157.94198059667968,42.53770191015625,157.80164959667968,42.40761391015625Q157.66132059667967,42.27752591015625,157.52740059667968,42.14055291015625Q157.3934815966797,42.00357791015625,157.2662945966797,41.86004891015625Q157.13910659667968,41.71651891015625,157.01895759667968,41.56677991015625Q156.89880959667968,41.41703891015625,156.78598959667968,41.26144991015625Q156.67316959667968,41.10585991015625,156.56794859667968,40.94479591015625Q156.46272859667968,40.78373191015625,156.3653625966797,40.61758091015625Q156.2679955966797,40.45142991015625,156.1787175966797,40.28059391015625Q156.08943959667968,40.10975691015625,156.0084635966797,39.93464491015625Q155.9274885966797,39.75953291015625,155.85501059667968,39.58056791015625Q155.78253359667968,39.401603910156254,155.71872959667968,39.21921691015625Q155.65492659667967,39.03683091015625,155.5999485966797,38.851461910156246Q155.5449715966797,38.666091910156254,155.49895359667968,38.47818661015625Q155.45293659667968,38.290281310156246,155.4159865966797,38.10029411015625Q155.3790385966797,37.91030601015625,155.35124959667968,37.71869281015625Q155.3234595966797,37.52707861015625,155.30489639667968,37.33430191015625Q155.2863330966797,37.14152431015625,155.2770394966797,36.94804761015625Q155.26774599667968,36.75457001015625,155.26774599667968,36.56086061015625Q155.26774599667968,36.36715031015625,155.2770394966797,36.17367361015625Q155.2863330966797,35.98019691015625,155.30489729667968,35.78741981015625Q155.3234605966797,35.59464221015625,155.35124959667968,35.40302851015625Q155.3790385966797,35.21141481015625,155.4159865966797,35.02142671015625Q155.45293659667968,34.83143901015625,155.49895359667968,34.64353371015625Q155.54497259667968,34.45562891015625,155.5999495966797,34.27025981015625Q155.65492659667967,34.08489041015625,155.71873059667968,33.90250401015625Q155.78253359667968,33.72011661015625,155.85501059667968,33.54115201015625Q155.9274885966797,33.36218741015625,156.0084635966797,33.18707511015625Q156.08943959667968,33.01196341015625,156.1787175966797,32.84112641015625Q156.2679955966797,32.67028901015625,156.3653625966797,32.50413851015625Q156.46272859667968,32.33798791015625,156.56794859667968,32.17692351015625Q156.67316959667968,32.01585961015625,156.78598959667968,31.86027001015625Q156.89881059667968,31.70468071015625,157.01895859667968,31.55494071015625Q157.13910659667968,31.40520051015625,157.2662945966797,31.26167081015625Q157.3934815966797,31.11814121015625,157.52740059667968,30.981167310156252Q157.66132059667967,30.84419341015625,157.80164959667968,30.71410581015625Q157.9419795966797,30.58401801015625,158.08838059667968,30.46112971015625Q158.23478259667968,30.33824111015625,158.38690259667968,30.222848010156248Q158.5390225966797,30.10745501015625,158.69649459667968,29.99983541015625Q158.8539685966797,29.89221571015625,159.01641459667968,29.79262891015625Q159.1788615966797,29.69304201015625,159.34588959667968,29.60172772015625Q159.5129185966797,29.51041341015625,159.68412559667968,29.42759162015625Q159.85533359667969,29.34476984015625,160.03030759667968,29.27064013015625Q160.2052825966797,29.19651049015625,160.38360259667968,29.13125148015625Q160.5619225966797,29.06599250015625,160.7431605966797,29.00976142015625Q160.92439659667968,28.95353031015625,161.1081105966797,28.90646259015625Q161.2918265966797,28.85939488015625,161.47757959667967,28.82160389015625Q161.6633295966797,28.78381293015625,161.85067359667968,28.75538974215625Q162.0380135966797,28.72696655615625,162.2264935966797,28.70797964215625Q162.4149725966797,28.68899272415625,162.6041355966797,28.67948781695625Q162.79329859667968,28.66998291015625,162.98269059667967,28.66998291015625Q163.17208059667968,28.66998291015625,163.36124659667968,28.67948781695625Q163.5504075966797,28.68899272415625,163.7388875966797,28.70797964215625Q163.9273665966797,28.72696655615625,164.1147075966797,28.75538973515625Q164.3020495966797,28.78381293015625,164.4878025966797,28.82160389015625Q164.67355359667968,28.85939488015625,164.85726959667969,28.90646258015625Q165.0409855966797,28.95353031015625,165.22222159667967,29.00976142015625Q165.4034575966797,29.06599250015625,165.58177559667968,29.13125151015625Q165.76009759667969,29.19651049015625,165.93507159667968,29.27064013015625Q166.1100465966797,29.34476984015625,166.28125359667968,29.42759162015625Q166.45246159667968,29.51041341015625,166.6194915966797,29.60172772015625Q166.78651859667968,29.69304201015625,166.94896459667967,29.79262901015625Q167.1114105966797,29.89221581015625,167.2688825966797,29.99983551015625Q167.42635759667968,30.10745501015625,167.57847559667968,30.22284791015625Q167.7305985966797,30.33824111015625,167.8770005966797,30.46112951015625Q168.0234015966797,30.58401801015625,168.1637305966797,30.71410561015625Q168.30406159667967,30.84419341015625,168.4379805966797,30.981167310156252Q168.57189959667969,31.11814121015625,168.6990875966797,31.26167081015625Q168.8262745966797,31.40520051015625,168.9464245966797,31.55494071015625Q169.0665725966797,31.70468071015625,169.1793935966797,31.86027001015625Q169.2922135966797,32.01585961015625,169.3974325966797,32.17692371015625Q169.5026535966797,32.33798791015625,169.6000195966797,32.50413851015625Q169.69738759667968,32.67028951015625,169.78666459667969,32.84112641015625Q169.8759425966797,33.01196341015625,169.9569165966797,33.18707561015625Q170.03789159667969,33.36218741015625,170.11036859667968,33.54115201015625Q170.1828455966797,33.72011661015625,170.24665059667967,33.90250351015625Q170.31045559667967,34.08489041015625,170.36543259667968,34.27025981015625Q170.4204105966797,34.45562841015625,170.4664265966797,34.64353321015625Q170.5124475966797,34.83143811015625,170.5493945966797,35.02142621015625Q170.5863415966797,35.21141431015625,170.6141315966797,35.40302851015625Q170.64192159667968,35.59464261015625,170.6604885966797,35.78742031015625Q170.6790505966797,35.98019741015625,170.6883425966797,36.17367361015625Q170.69763559667967,36.36715031015625,170.69763559667967,36.56086061015625ZM172.67750559667968,56.27818491015625L175.1688425966797,58.05896191015625L175.1692485966797,58.058391910156246Q175.3905295966797,58.21655991015625,175.63359259667968,58.33863591015625Q175.87665559667968,58.460712910156246,176.13566159667968,58.54376191015625Q176.39466859667968,58.62681391015625,176.66339859667968,58.668843910156255Q176.9321265966797,58.710872910156255,177.2041225966797,58.710872910156255Q177.3760335966797,58.710872910156255,177.5471195966797,58.69402291015625Q177.71820059667968,58.67717391015625,177.88680259667967,58.64363291015625Q178.05541259667967,58.61009591015625,178.2199175966797,58.56019391015625Q178.38442259667968,58.510289910156246,178.5432435966797,58.44450191015625Q178.70206859667968,58.378715910156245,178.85367959667968,58.29767791015625Q179.00529059667969,58.21664091015625,179.1482275966797,58.12113191015625Q179.29116859667968,58.02562491015625,179.4240565966797,57.916564910156254Q179.55694159667968,57.80750691015625,179.67849759667968,57.68594791015625Q179.8000565966797,57.56438991015625,179.9091185966797,57.431502910156254Q180.01817359667967,57.298614910156246,180.1136815966797,57.15567391015625Q180.2091905966797,57.01273691015625,180.2902295966797,56.86112591015625Q180.37126559667968,56.70951691015625,180.43704959667969,56.550691910156246Q180.50283859667968,56.39187091015625,180.55274159667968,56.22736391015625Q180.60264559667968,56.06285691015625,180.63618059667968,55.89424891015625Q180.6697235966797,55.72564491015625,180.6865725966797,55.55456391015625Q180.70342259667967,55.38348191015625,180.70342259667967,55.211570910156254Q180.70342259667967,55.00350591015625,180.67876459667968,54.79690891015625Q180.6541095966797,54.59031291015625,180.6051485966797,54.38809391015625Q180.55618659667968,54.18587491015625,180.4836085966797,53.99088091015625Q180.41102559667968,53.79588691015625,180.3158535966797,53.610869910156254Q180.2206805966797,53.425851910156254,180.10424759667967,53.253413910156254Q179.98782359667968,53.08097791015625,179.85177959667968,52.92355391015625Q179.71573659667968,52.766128910156255,179.5620005966797,52.625934910156246Q179.4082645966797,52.48573891015625,179.23899459667967,52.36474991015625L179.2394025966797,52.36418191015625L176.74806359667969,50.58340291015625Q173.7446025966797,48.43656691015625,170.2290705966797,47.30931891015625Q166.71353759667969,46.18206791015625,163.0216995966797,46.18206791015625Q159.32986259667967,46.18206791015625,155.81432759667968,47.30931891015625Q152.2987937966797,48.43656691015625,149.2953338966797,50.58340291015625L146.80399869667968,52.36418191015625L146.8044058966797,52.36474991015625Q146.63513879667968,52.48574091015625,146.48140119667968,52.62593691015625Q146.32766365667968,52.76613091015625,146.19162213667968,52.92355491015625Q146.0555806166797,53.080981910156254,145.9391520666797,53.25341791015625Q145.82272356667968,53.42585591015625,145.7275487766797,53.61087391015625Q145.6323739266797,53.795890910156245,145.55979393667968,53.990884910156254Q145.4872139266797,54.18587891015625,145.43825148767968,54.38809791015625Q145.38928903667968,54.59031691015625,145.3646341056797,54.79691291015625Q145.33997917175267,55.00350791015625,145.33997917175267,55.211570910156254Q145.33997917175267,55.38348191015625,145.3568292576797,55.55456391015625Q145.3736793436797,55.72564491015625,145.40721723467968,55.89424891015625Q145.44075512667968,56.06285691015625,145.49065783667967,56.22736391015625Q145.5405605766797,56.391871910156254,145.6063474966797,56.550693910156255Q145.6721344566797,56.70951891015625,145.7531720366797,56.86112991015625Q145.83420967667968,57.01274091015625,145.92971747667968,57.15567791015625Q146.0252253966797,57.29861591015625,146.1342836666797,57.43150491015625Q146.2433419866797,57.564391910156246,146.3649003966797,57.68594891015625Q146.4864587966797,57.80750891015625,146.61934669667968,57.91656691015625Q146.7522346966797,58.02562491015625,146.8951720966797,58.12113191015625Q147.0381097966797,58.21664191015625,147.18972059667968,58.29767991015625Q147.34133119667968,58.37871891015625,147.5001549966797,58.44450391015625Q147.65897889667968,58.510291910156255,147.8234858966797,58.56019591015625Q147.9879931966797,58.61009791015625,148.1565994966797,58.64363491015625Q148.32520579667968,58.67717391015625,148.4962877966797,58.69402491015625Q148.6673695966797,58.710872910156255,148.83927919667968,58.710872910156255Q149.11127519667968,58.710872910156255,149.38000439667968,58.668843910156255Q149.64873359667968,58.62681391015625,149.90774059667967,58.54376191015625Q150.1667480966797,58.460712910156246,150.40981049667968,58.33863591015625Q150.6528734966797,58.21655991015625,150.8741530966797,58.058391910156246L150.8745593966797,58.05896191015625L153.3658923966797,56.27818691015625Q154.89768599667968,55.18328091015625,156.5536345966797,54.475574910156254L156.5536345966797,60.442748910156254L169.4118745966797,60.442748910156254L169.4118745966797,54.44252991015625Q171.1097205966797,55.157552910156255,172.67750559667968,56.27818491015625ZM170.3786675966797,62.31882891015625L164.9498535966797,68.66467291015624L165.88294959667968,68.66467291015624L168.6437605966797,69.12598391015625Q168.4982525966797,69.24879491015625,168.36692959667968,69.38667691015624Q168.2356075966797,69.52455891015626,168.1200215966797,69.67587691015625Q168.00443659667968,69.82718691015626,167.9059525966797,69.99015091015625Q167.8074645966797,70.15311391015625,167.7272455966797,70.32580591015625Q167.64702259667968,70.49848891015625,167.5860115966797,70.67886391015625Q167.5250015966797,70.85923791015625,167.48392659667968,71.04516591015624Q167.4428465966797,71.23108691015625,167.4221835966797,71.42037591015625Q167.40152359667968,71.60966091015625,167.40152559667968,71.80007591015625Q167.40152559667968,71.97198491015625,167.41837459667968,72.14306591015625Q167.4352245966797,72.31414791015625,167.46876159667968,72.48275391015625Q167.50230059667967,72.65135991015626,167.55220259667968,72.81586791015624Q167.60210459667968,72.98037291015625,167.66789059667968,73.13919491015625Q167.7336765966797,73.29801891015626,167.8147165966797,73.44963091015626Q167.8957535966797,73.60124191015625,167.9912625966797,73.74417891015625Q168.08677059667968,73.88711891015626,168.1958295966797,74.02000791015625Q168.3048875966797,74.15289291015625,168.4264445966797,74.27445191015624Q168.54800459667968,74.39601091015625,168.68089259667968,74.50507391015626Q168.8137815966797,74.61412791015624,168.95671659667968,74.70963291015624Q169.0996555966797,74.80514491015626,169.2512665966797,74.88618091015624Q169.40287759667967,74.96721991015625,169.5616985966797,75.03300491015625Q169.7205235966797,75.09879291015625,169.88503259667968,75.14869691015625Q170.0495395966797,75.19860091015624,170.21814559667968,75.23213591015625Q170.38675259667968,75.26567791015626,170.5578345966797,75.28253191015625Q170.72891659667968,75.29937791015625,170.90082559667968,75.29937791015625Q171.18578959667968,75.29937791015625,171.46699859667967,75.25326891015625Q171.7482065966797,75.20716491015625,172.0182535966797,75.11616491015624Q172.28829959667968,75.02516891015625,172.5400635966797,74.89167391015624Q172.7918285966797,74.75818591015624,173.01867659667968,74.58571991015626L173.0191005966797,74.58627291015625L177.47977059667969,71.19494291015624Q178.60231759667968,70.34149891015625,179.03595759667968,69.01237891015626Q179.4351425966797,67.78885691015626,179.1248855966797,66.53322991015625Q178.81462859667968,65.27760291015625,177.89152559667968,64.38081391015625Q176.8887555966797,63.40661991015625,175.49790959667968,63.17422091015625L170.3786675966797,62.31882891015625ZM161.0158825966797,68.66467291015624L155.5967835966797,62.33018091015625L150.54549029667967,63.17422091015625Q149.15464259667968,63.40662391015625,148.15187119667968,64.38081391015625Q147.2287703966797,65.27760691015625,146.9185146966797,66.53323391015624Q146.60825919667968,67.78885991015625,147.0074466966797,69.01238291015625Q147.4410871966797,70.34149891015625,148.5636302966797,71.19494291015624L153.0243024966797,74.58627291015625L153.02472539667968,74.58571591015625Q153.2515735966797,74.75818291015625,153.50333789667968,74.89167391015624Q153.75510219667967,75.02516591015625,154.0251473966797,75.11616491015624Q154.2951926966797,75.20716091015625,154.57640269667968,75.25327291015626Q154.8576125966797,75.29937791015625,155.1425780966797,75.29937791015625Q155.31448749667967,75.29937791015625,155.48556959667968,75.28253191015625Q155.6566515966797,75.26567791015626,155.82525759667968,75.23213991015625Q155.9938635966797,75.19860091015624,156.15837059667967,75.14869691015625Q156.3228785966797,75.09879291015625,156.4817015966797,75.03300491015625Q156.64052559667968,74.96721991015625,156.79213759667968,74.88618491015626Q156.94374759667969,74.80514491015626,157.08668459667967,74.70963691015625Q157.2296215966797,74.61413191015626,157.3625105966797,74.50507391015626Q157.49539859667968,74.39601091015625,157.6169565966797,74.27445191015624Q157.7385155966797,74.15289291015625,157.8475745966797,74.02000791015625Q157.9566325966797,73.88711891015626,158.0521395966797,73.74417891015625Q158.1476475966797,73.60124191015625,158.2286855966797,73.44963091015626Q158.30972259667968,73.29802291015625,158.37550959667968,73.13919791015624Q158.44129759667968,72.98037691015625,158.49119959667968,72.81586791015624Q158.54110259667968,72.65135991015626,158.57463959667967,72.48275391015625Q158.6081785966797,72.31414791015625,158.6250285966797,72.14306591015625Q158.64187859667967,71.97198491015625,158.64187859667967,71.80007591015625Q158.64187759667968,71.60966091015625,158.6212155966797,71.42037191015625Q158.6005555966797,71.23108691015625,158.5594785966797,71.04516591015624Q158.5184005966797,70.85923791015625,158.4573905966797,70.67886391015625Q158.39638159667967,70.49848891015625,158.31616159667968,70.32580591015625Q158.2359385966797,70.15311391015625,158.13745359667968,69.99015091015625Q158.0389675966797,69.82718691015626,157.9233815966797,69.67587291015624Q157.80779459667968,69.52455491015624,157.67647259667967,69.38667291015625Q157.5451495966797,69.24879491015625,157.3996415966797,69.12598391015625L160.16045159667968,68.66467291015624L161.0158825966797,68.66467291015624Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><g><path d="M127.34001159667969,13.66998291015625C127.34001159667969,12.01312851015625,128.68315659667968,10.66998291015625,130.3400115966797,10.66998291015625C131.9968665966797,10.66998291015625,133.3400115966797,12.01312851015625,133.3400115966797,13.66998291015625L133.3400115966797,16.66998291015625L139.3400115966797,16.66998291015625C141.54915059667968,16.66998291015625,143.3400115966797,18.46084401015625,143.3400115966797,20.66998291015625L143.3400115966797,22.66998291015625C143.3400115966797,23.22226691015625,142.89229559667967,23.66998291015625,142.3400115966797,23.66998291015625L117.34001169667968,23.66998291015625C116.78772687667968,23.66998291015625,116.34001159667969,23.22226691015625,116.34001159667969,22.66998291015625L116.34001159667969,20.66998291015625C116.34001159667969,18.46084401015625,118.13087269667969,16.66998291015625,120.34001209667969,16.66998291015625L127.34001159667969,16.66998291015625L127.34001159667969,13.66998291015625ZM117.51383969667968,48.66998291015625C117.51383969667968,51.98369191015625,120.2001313966797,54.66998291015625,123.51384119667969,54.66998291015625L136.16601159667968,54.66998291015625C139.4797205966797,54.66998291015625,142.16601159667968,51.98369191015625,142.16601159667968,48.66998291015625L142.16601159667968,25.06471991015625L117.51383969667968,25.06471991015625L117.51383969667968,48.66998291015625ZM140.16601159667968,32.16998291015625L140.16601159667968,27.06471991015625L119.51383969667968,27.06471991015625L119.51383969667968,48.66998291015625Q119.51383969667968,50.32683591015625,120.6854128966797,51.49840891015625Q121.85698599667968,52.66998291015625,123.51384119667969,52.66998291015625L136.16601159667968,52.66998291015625Q137.8228645966797,52.66998291015625,138.9944365966797,51.49840891015625Q140.16601159667968,50.32683591015625,140.16601159667968,48.66998291015625L140.16601159667968,46.38050491015625L131.6009975966797,46.38050491015625L131.6009975966797,44.01208491015625L140.16601159667968,44.01208491015625L140.16601159667968,40.459485910156246L131.6009975966797,40.459485910156246L131.6009975966797,38.09106491015625L140.16601159667968,38.09106491015625L140.16601159667968,34.538404910156245L131.6009975966797,34.538404910156245L131.6009975966797,32.16998291015625L140.16601159667968,32.16998291015625Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g></g></g></svg>\n',
  restroom:
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-315.99 -105.33)"><g clip-path="url(#master_svgd_85_0969)"><g><path d="M384.839599890625,122.67005157470703Q384.839599890625,122.81734327470703,384.832370890625,122.96445797470703Q384.825145890625,123.11157227470703,384.810708890625,123.25815487470703Q384.796269890625,123.40473747470703,384.774657890625,123.55043407470703Q384.753043890625,123.69613167470703,384.724309890625,123.84059337470703Q384.695573890625,123.98505497470703,384.659783890625,124.12793307470703Q384.623996890625,124.27081017470704,384.581239890625,124.41175987470703Q384.538482890625,124.55270867470703,384.488860890625,124.69139007470703Q384.439239890625,124.83007147470703,384.382873890625,124.96615127470703Q384.326507890625,125.10223107470703,384.263530890625,125.23538207470703Q384.200557890625,125.36853217470703,384.131126890625,125.49843217470703Q384.061692890625,125.62833217470703,383.98596989062503,125.75466827470703Q383.910245890625,125.88100437470703,383.828414890625,126.00347237470703Q383.746583890625,126.12594127470703,383.658843890625,126.24424647470703Q383.571101890625,126.36255267470703,383.477660890625,126.47641087470703Q383.384219890625,126.59026817470703,383.285302890625,126.69940357470703Q383.186387890625,126.80854057470702,383.082236890625,126.91269157470703Q382.978084890625,127.01684157470703,382.868949890625,127.11575757470703Q382.759814890625,127.21467257470704,382.645957890625,127.30811357470704Q382.532096890625,127.40155457470703,382.413791890625,127.48929457470703Q382.295486890625,127.57703657470704,382.173017890625,127.65886757470703Q382.050548890625,127.74069857470703,381.924213890625,127.81642257470703Q381.797875890625,127.89214557470703,381.667977890625,127.96157857470703Q381.538076890625,128.03101157470704,381.404925890625,128.09398657470703Q381.271773890625,128.15696157470703,381.135696890625,128.21332757470702Q380.999614890625,128.26969357470702,380.860934890625,128.31931457470702Q380.722253890625,128.36893657470702,380.581306890625,128.41169357470704Q380.440354890625,128.45444857470704,380.297477890625,128.49023857470704Q380.154599890625,128.52602657470703,380.010139890625,128.55476157470704Q379.865676890625,128.58349757470702,379.719979890625,128.60510957470703Q379.574283890625,128.62672257470703,379.427699890625,128.64115957470702Q379.281119890625,128.65559657470703,379.134004890625,128.66282457470703Q378.986892890625,128.67005157470703,378.839599890625,128.67005157470703Q378.692306890625,128.67005157470703,378.545192890625,128.66282357470703Q378.398078890625,128.65559657470703,378.251496890625,128.64115957470702Q378.10491389062497,128.62672257470703,377.959215890625,128.60511057470703Q377.813518890625,128.58349757470702,377.66905689062503,128.55476157470704Q377.524594890625,128.52602657470703,377.381718890625,128.49023857470704Q377.238840890625,128.45444857470704,377.097891890625,128.41169357470704Q376.956941890625,128.36893657470702,376.818259890625,128.31931457470702Q376.679577890625,128.26969357470702,376.543497890625,128.21332757470702Q376.407417890625,128.15696157470703,376.274266890625,128.09398657470703Q376.141117890625,128.03101157470704,376.011218890625,127.96157857470703Q375.881318890625,127.89214557470703,375.754981890625,127.81642157470704Q375.628645890625,127.74069857470703,375.506177890625,127.65886757470703Q375.383708890625,127.57703657470704,375.265403890625,127.48929557470703Q375.147097890625,127.40155457470703,375.033239890625,127.30811357470704Q374.919381890625,127.21467357470704,374.810245890625,127.11575857470703Q374.701108890625,127.01684357470702,374.596957890625,126.91269157470703Q374.492806890625,126.80854157470704,374.393891890625,126.69940557470703Q374.294976890625,126.59027007470704,374.201536890625,126.47641277470703Q374.108094890625,126.36255457470703,374.020351890625,126.24424837470703Q373.932611890625,126.12594227470703,373.850780890625,126.00347327470703Q373.768949890625,125.88100437470703,373.693226890625,125.75466827470703Q373.617503890625,125.62833217470703,373.548071890625,125.49843307470704Q373.478638890625,125.36853217470703,373.415663890625,125.23538207470703Q373.352687890625,125.10223197470702,373.296321890625,124.96615217470703Q373.239955890625,124.83007237470703,373.190333890625,124.69139097470703Q373.140714890625,124.55270907470702,373.097957890625,124.41176037470703Q373.055200890625,124.27081057470703,373.019411890625,124.12793257470703Q372.983622890625,123.98505497470703,372.954886890625,123.84059337470703Q372.926150890625,123.69613167470703,372.904539890625,123.55043457470703Q372.882928890625,123.40473747470703,372.868491890625,123.25815487470703Q372.854055890625,123.11157227470703,372.846826890625,122.96445747470703Q372.839599890625,122.81734327470703,372.839599890625,122.67005157470703Q372.839599890625,122.52275947470703,372.846827890625,122.37564467470703Q372.854055890625,122.22853087470703,372.868491890625,122.08194827470703Q372.882928890625,121.93536567470703,372.904539890625,121.78966807470704Q372.926150890625,121.64397047470703,372.954886890625,121.49950887470703Q372.983622890625,121.35504727470703,373.019410890625,121.21216967470703Q373.055200890625,121.06929257470703,373.097957890625,120.92834327470703Q373.140714890625,120.78739357470702,373.190334890625,120.64871217470703Q373.239955890625,120.51003047470704,373.296321890625,120.37395067470703Q373.352687890625,120.23787117470704,373.415662890625,120.10472087470703Q373.478638890625,119.97157077470703,373.548071890625,119.84167097470703Q373.617503890625,119.71177127470703,373.693226890625,119.58543487470703Q373.768949890625,119.45909857470703,373.850780890625,119.33662987470703Q373.932611890625,119.21416137470703,374.020352890625,119.09585547470704Q374.108094890625,118.97754957470703,374.201536890625,118.86369177470704Q374.294976890625,118.74983357470703,374.393890890625,118.64069767470703Q374.492806890625,118.53156187470704,374.596957890625,118.42741087470704Q374.701108890625,118.32325987470703,374.810245890625,118.22434487470703Q374.919380890625,118.12542977470703,375.033238890625,118.03198887470703Q375.147096890625,117.93854787470703,375.265402890625,117.85080637470703Q375.383708890625,117.76306457470703,375.506176890625,117.68123377470702Q375.628644890625,117.59940290470703,375.754981890625,117.52367979470704Q375.881318890625,117.44795680470703,376.011218890625,117.37852394470703Q376.141117890625,117.30909109470703,376.274266890625,117.24611580470703Q376.407417890625,117.18314045470703,376.543497890625,117.12677434470703Q376.679577890625,117.07040822470704,376.818258890625,117.02078717470702Q376.956941890625,116.97116607470703,377.097891890625,116.92840954470704Q377.238840890625,116.88565301470703,377.381718890625,116.84986403470702Q377.524594890625,116.81407506470703,377.66905689062503,116.78533987470703Q377.813518890625,116.75660468670704,377.959215890625,116.73499251170703Q378.10491389062497,116.71338032570704,378.251495890625,116.69894321270704Q378.398078890625,116.68450609870703,378.545192890625,116.67727883670703Q378.692306890625,116.67005157470703,378.839599890625,116.67005157470703Q378.986892890625,116.67005157470703,379.134006890625,116.67727883670703Q379.281119890625,116.68450609870703,379.427701890625,116.69894321270704Q379.574283890625,116.71338032570704,379.719979890625,116.73499250370703Q379.865676890625,116.75660468670704,380.010139890625,116.78533987470703Q380.154599890625,116.81407506470703,380.297477890625,116.84986403470702Q380.440354890625,116.88565301470703,380.581306890625,116.92840954470704Q380.722253890625,116.97116607470703,380.860934890625,117.02078714470703Q380.999614890625,117.07040822470704,381.135696890625,117.12677434470703Q381.271773890625,117.18314045470703,381.404925890625,117.24611580470703Q381.538076890625,117.30909115470703,381.667977890625,117.37852400470703Q381.797875890625,117.44795686470704,381.924211890625,117.52367997470704Q382.050548890625,117.59940302470703,382.173017890625,117.68123387470703Q382.295486890625,117.76306487470703,382.413793890625,117.85080637470703Q382.532098890625,117.93854797470703,382.645957890625,118.03198887470703Q382.759814890625,118.12542977470703,382.868953890625,118.22434477470703Q382.978087890625,118.32325987470703,383.082238890625,118.42741087470704Q383.186389890625,118.53156187470704,383.285304890625,118.64069767470703Q383.384219890625,118.74983357470703,383.47766289062497,118.86369177470704Q383.571101890625,118.97754957470703,383.658843890625,119.09585547470704Q383.746585890625,119.21416137470703,383.828414890625,119.33662987470703Q383.910245890625,119.45909857470703,383.98596989062503,119.58543487470703Q384.061690890625,119.71177147470704,384.131124890625,119.84167147470703Q384.200557890625,119.97157097470703,384.263532890625,120.10472107470703Q384.326507890625,120.23787117470704,384.382873890625,120.37395067470703Q384.439239890625,120.51003047470704,384.488860890625,120.64871217470703Q384.538482890625,120.78739357470702,384.581241890625,120.92834327470703Q384.623996890625,121.06929257470703,384.659785890625,121.21217007470703Q384.695571890625,121.35504767470704,384.724307890625,121.49950937470703Q384.753043890625,121.64397047470703,384.774655890625,121.78966807470704Q384.796268890625,121.93536567470703,384.810706890625,122.08194827470703Q384.825143890625,122.22853087470703,384.832370890625,122.37564467470703Q384.839599890625,122.52275947470703,384.839599890625,122.67005157470703ZM385.339599890625,146.11048857470703L389.490115890625,157.52440657470703L389.490584890625,157.52423857470703Q389.555953890625,157.70399857470704,389.647910890625,157.87171557470703Q389.739867890625,158.03943657470703,389.856273890625,158.19120757470702Q389.972682890625,158.34297957470704,390.110829890625,158.47527657470704Q390.248977890625,158.60757457470703,390.405643890625,158.71730757470704Q390.562308890625,158.82704157470704,390.733850890625,158.91165957470702Q390.905387890625,158.99628057470704,391.087806890625,159.05381057470703Q391.270225890625,159.11134357470704,391.459275890625,159.14044557470703Q391.648324890625,159.16954757470702,391.839599890625,159.16955157470704Q391.962392890625,159.16955157470704,392.084592890625,159.15751657470702Q392.206794890625,159.14547757470703,392.327224890625,159.12152057470703Q392.447658890625,159.09756857470703,392.565162890625,159.06192357470704Q392.682666890625,159.02627957470702,392.796111890625,158.97928657470703Q392.909558890625,158.93229657470704,393.017852890625,158.87441257470704Q393.126145890625,158.81652857470704,393.228242890625,158.74830657470704Q393.330342890625,158.68008457470702,393.425263890625,158.60218857470704Q393.520183890625,158.52429157470704,393.607011890625,158.43746157470702Q393.693839890625,158.35063957470703,393.771739890625,158.25571457470704Q393.849637890625,158.16079757470703,393.917855890625,158.05869257470704Q393.986077890625,157.95659657470702,394.043960890625,157.84830457470702Q394.101844890625,157.74001357470704,394.148833890625,157.62656357470703Q394.195827890625,157.51312257470704,394.231471890625,157.39561457470703Q394.267116890625,157.27811057470703,394.291070890625,157.15767657470704Q394.315026890625,157.03724657470704,394.32706289062503,156.91504657470705Q394.339099890625,156.79284657470703,394.339099890625,156.67005157470703Q394.339099890625,156.22970157470704,394.188613890625,155.81586457470704L394.189082890625,155.81569657470703L390.339599890625,145.22961457470703L390.339599890625,134.67005157470703Q390.339599890625,132.80609157470704,389.021579890625,131.48807157470702Q387.703559890625,130.17005157470703,385.839599890625,130.17005157470703L370.83959959062497,130.17005157470703Q368.975638890625,130.17005157470703,367.657619490625,131.48807157470702Q366.339599590625,132.80609157470704,366.339599590625,134.67005157470703L366.339599590625,145.22961457470703L362.490116120625,155.81569657470703L362.490585560625,155.81586457470704Q362.340099573135,156.22970157470704,362.340099573135,156.67005157470703Q362.340099573136,156.79284657470703,362.352135347625,156.91504657470705Q362.364171121625,157.03724657470704,362.388126756625,157.15767657470704Q362.412082396625,157.27811057470703,362.447727200625,157.39561457470703Q362.483371990625,157.51312257470704,362.530362670625,157.62656357470703Q362.577353360625,157.74001357470704,362.635237370625,157.84830457470702Q362.693121400625,157.95659657470702,362.761341270625,158.05869257470704Q362.829561170625,158.16079757470703,362.907459970625,158.25571457470704Q362.985358710625,158.35063957470703,363.072186170625,158.43746157470702Q363.159013690625,158.52429157470704,363.253933670625,158.60218857470704Q363.348853590625,158.68008457470702,363.450951790625,158.74830657470704Q363.553050190625,158.81652857470704,363.661343590625,158.87441257470704Q363.769636890625,158.93229657470704,363.883082290625,158.97928657470703Q363.996527890625,159.02627957470702,364.114032990625,159.06192357470704Q364.231538190625,159.09756857470703,364.351971190625,159.12152057470703Q364.472404490625,159.14547757470703,364.594605890625,159.15751657470702Q364.716807390625,159.16955157470704,364.839599590625,159.16955157470704Q365.030875190625,159.16954757470702,365.219923290625,159.14044557470703Q365.408971290625,159.11134357470704,365.591389690625,159.05381057470703Q365.773807990625,158.99628457470703,365.945348290625,158.91166657470703Q366.116888990625,158.82704957470702,366.273556190625,158.71731157470703Q366.430223490625,158.60757457470703,366.568369890625,158.47527657470704Q366.706515790625,158.34297957470704,366.822923190625,158.19120757470702Q366.939331090625,158.03943657470703,367.031289090625,157.87171957470701Q367.123247190625,157.70399857470704,367.188613890625,157.52423857470703L367.189083090625,157.52440657470703L371.33959959062497,146.11048857470703L371.33959959062497,139.67005157470703L371.83959959062497,139.67005157470703L371.83959959062497,147.26545857470703L365.839599590625,167.67005157470703L371.83959959062497,167.67005157470703L371.83959959062497,177.67005157470703L371.840199490625,177.67005157470703Q371.840199490625,177.81740557470704,371.854641890625,177.96404257470704Q371.869085290625,178.11068757470701,371.897830990625,178.25520357470702Q371.926578490625,178.39972657470702,371.969351790625,178.54073357470702Q372.012124990625,178.68173957470702,372.068513890625,178.81787157470703Q372.124902690625,178.95400957470702,372.194364590625,179.08396157470702Q372.263825390625,179.21391257470702,372.345688890625,179.33642557470702Q372.427552890625,179.45894657470703,372.521031890625,179.57284957470702Q372.614511890625,179.68675657470703,372.718702890625,179.79094657470702Q372.822896890625,179.89514157470703,372.936800890625,179.98861657470704Q373.050704890625,180.08209657470704,373.173221890625,180.16395557470702Q373.295739890625,180.24582257470703,373.425691890625,180.31528457470702Q373.555642890625,180.38474257470705,373.691776890625,180.44112757470702Q373.827912890625,180.49752057470704,373.968919890625,180.54029857470704Q374.109925890625,180.58306857470703,374.254445890625,180.61181657470703Q374.398965890625,180.64056757470703,374.545606890625,180.65501357470703Q374.692248890625,180.66945257470704,374.839599890625,180.66945257470704Q374.986950890625,180.66945257470704,375.133592890625,180.65501357470703Q375.280232890625,180.64056757470703,375.424751890625,180.61181657470703Q375.569272890625,180.58307657470704,375.710279890625,180.54029857470704Q375.851284890625,180.49752457470703,375.987418890625,180.44113157470701Q376.123553890625,180.38474257470705,376.253506890625,180.31528457470702Q376.383458890625,180.24582657470702,376.505975890625,180.16395957470704Q376.628493890625,180.08209957470703,376.742397890625,179.98862057470703Q376.856301890625,179.89514157470703,376.960494890625,179.79094657470702Q377.064688890625,179.68675657470703,377.158166890625,179.57285357470704Q377.251645890625,179.45894657470703,377.333508890625,179.33642557470702Q377.415372890625,179.21391257470702,377.484832890625,179.08395757470703Q377.554293890625,178.95400657470702,377.610681890625,178.81786757470704Q377.667071890625,178.68173257470704,377.709846890625,178.54072557470704Q377.752620890625,178.39972257470703,377.781365890625,178.25520357470702Q377.810113890625,178.11068757470701,377.824556890625,177.96404257470704Q377.839000890625,177.81740557470704,377.838999890625,177.67005157470703L377.839599890625,177.67005157470703L377.839599890625,167.67005157470703L378.839599890625,167.67005157470703L378.839599890625,177.67005157470703L378.840198890625,177.67005157470703Q378.840198890625,177.81740557470704,378.854640890625,177.96404257470704Q378.869084890625,178.11068757470701,378.897830890625,178.25520357470702Q378.926578890625,178.39972657470702,378.969352890625,178.54073357470702Q379.012124890625,178.68173957470702,379.068511890625,178.81787157470703Q379.124902890625,178.95400957470702,379.19436289062503,179.08396157470702Q379.263824890625,179.21391257470702,379.345687890625,179.33642557470702Q379.427550890625,179.45894657470703,379.521030890625,179.57284957470702Q379.614509890625,179.68675657470703,379.71870189062497,179.79094657470702Q379.822894890625,179.89514157470703,379.936799890625,179.98861657470704Q380.050702890625,180.08209657470704,380.173219890625,180.16395557470702Q380.295737890625,180.24582257470703,380.425691890625,180.31528457470702Q380.555642890625,180.38474257470705,380.691775890625,180.44112757470702Q380.827910890625,180.49752057470704,380.968917890625,180.54029857470704Q381.109923890625,180.58306857470703,381.254443890625,180.61181657470703Q381.398965890625,180.64056757470703,381.545608890625,180.65501357470703Q381.692248890625,180.66945257470704,381.839599890625,180.66945257470704Q381.986949890625,180.66945257470704,382.133592890625,180.65501357470703Q382.280234890625,180.64056757470703,382.424752890625,180.61181657470703Q382.569274890625,180.58307657470704,382.710280890625,180.54029857470704Q382.851287890625,180.49752457470703,382.987418890625,180.44113157470701Q383.123553890625,180.38474257470705,383.253507890625,180.31528457470702Q383.383458890625,180.24582657470702,383.505975890625,180.16395957470704Q383.628495890625,180.08209957470703,383.742400890625,179.98862057470703Q383.856303890625,179.89514157470703,383.960494890625,179.79094657470702Q384.064689890625,179.68675657470703,384.158166890625,179.57285357470704Q384.251643890625,179.45894657470703,384.333507890625,179.33642557470702Q384.415372890625,179.21391257470702,384.484832890625,179.08395757470703Q384.554294890625,178.95400657470702,384.610681890625,178.81786757470704Q384.667071890625,178.68173257470704,384.709846890625,178.54072557470704Q384.752620890625,178.39972257470703,384.781364890625,178.25520357470702Q384.810113890625,178.11068757470701,384.824557890625,177.96404257470704Q384.839000890625,177.81740557470704,384.839000890625,177.67005157470703L384.839599890625,177.67005157470703L384.839599890625,167.67005157470703L391.839599890625,167.67005157470703L384.839599890625,146.93113757470704L384.839599890625,139.67005157470703L385.339599890625,139.67005157470703L385.339599890625,146.11048857470703Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><g><path d="M344.820312234375,122.34000396728516Q344.820312234375,122.48729566728515,344.813083234375,122.63441036728516Q344.805858234375,122.78152466728515,344.791422234375,122.92810726728516Q344.776983234375,123.07468986728516,344.755371234375,123.22038646728515Q344.733757234375,123.36608406728516,344.705023234375,123.51054576728515Q344.676288234375,123.65500736728515,344.640499234375,123.79788546728516Q344.604709234375,123.94076256728516,344.561954234375,124.08171226728516Q344.519199234375,124.22266106728516,344.469578234375,124.36134246728516Q344.419956234375,124.50002386728515,344.363588234375,124.63610366728516Q344.307222234375,124.77218346728516,344.244247234375,124.90533446728516Q344.181272234375,125.03848456728515,344.111841234375,125.16838456728516Q344.042408234375,125.29828456728515,343.966682234375,125.42462066728515Q343.89096023437503,125.55095676728516,343.809128234375,125.67342476728516Q343.727299234375,125.79589366728516,343.639557234375,125.91419886728515Q343.551815234375,126.03250506728516,343.458376234375,126.14636326728515Q343.364935234375,126.26022056728516,343.266020234375,126.36935596728516Q343.167103234375,126.47849296728515,343.062952234375,126.58264396728515Q342.958801234375,126.68679396728515,342.849664234375,126.78570996728516Q342.740529234375,126.88462496728516,342.626672234375,126.97806596728516Q342.512813234375,127.07150696728516,342.394508234375,127.15924696728516Q342.276201234375,127.24698896728516,342.153732234375,127.32881996728516Q342.031263234375,127.41065096728515,341.904927234375,127.48637496728516Q341.77859123437497,127.56209796728515,341.648692234375,127.63153096728516Q341.518791234375,127.70096396728516,341.385641234375,127.76393896728516Q341.252491234375,127.82691396728515,341.116411234375,127.88327996728516Q340.980331234375,127.93964596728516,340.841650234375,127.98926696728516Q340.702968234375,128.03888896728515,340.562019234375,128.08164596728517Q340.421070234375,128.12440096728517,340.278192234375,128.16019096728516Q340.135315234375,128.19597896728516,339.990853234375,128.22471396728517Q339.846391234375,128.25344996728515,339.700695234375,128.27506196728515Q339.554998234375,128.29667496728516,339.408416234375,128.31111196728514Q339.261833234375,128.32554896728516,339.114718234375,128.33277696728516Q338.967603234375,128.34000396728516,338.820312234375,128.34000396728516Q338.673020234375,128.34000396728516,338.525905234375,128.33277596728516Q338.378792234375,128.32554896728516,338.232210234375,128.31111196728514Q338.085626234375,128.29667496728516,337.939929234375,128.27506296728515Q337.794231234375,128.25344996728515,337.649770234375,128.22471396728517Q337.505308234375,128.19597896728516,337.362430234375,128.16019096728516Q337.219553234375,128.12440096728517,337.078604234375,128.08164596728517Q336.937654534375,128.03888896728515,336.798973034375,127.98926696728516Q336.660290734375,127.93964596728516,336.524210934375,127.88327996728516Q336.388131134375,127.82691396728515,336.254981034375,127.76393896728516Q336.121831934375,127.70096396728516,335.991931934375,127.63153096728516Q335.862031934375,127.56209796728515,335.735694934375,127.48637396728516Q335.609358834375,127.41065096728515,335.486889834375,127.32881996728516Q335.364421834375,127.24698896728516,335.246115734375,127.15924796728515Q335.127810434375,127.07150696728516,335.013953234375,126.97806596728516Q334.900095034375,126.88462596728516,334.790958434375,126.78571096728515Q334.681822334375,126.68679596728515,334.577671034375,126.58264396728515Q334.473520234375,126.47849396728516,334.374604734375,126.36935796728515Q334.275690034375,126.26022246728516,334.182249034375,126.14636516728515Q334.088808034375,126.03250696728516,334.001066234375,125.91420076728515Q333.913324334375,125.79589466728515,333.831493834375,125.67342566728516Q333.749662834375,125.55095676728516,333.673939734375,125.42462066728515Q333.598217034375,125.29828456728515,333.528784734375,125.16838546728516Q333.459351534375,125.03848456728515,333.396376134375,124.90533446728516Q333.333400734375,124.77218436728515,333.277034734375,124.63610456728516Q333.220668834375,124.50002476728515,333.171048134375,124.36134336728516Q333.121427034375,124.22266146728515,333.078670534375,124.08171276728515Q333.035913934375,123.94076296728515,333.000124934375,123.79788496728516Q332.964335434375,123.65500736728515,332.935600234375,123.51054576728515Q332.906865134375,123.36608406728516,332.885253434375,123.22038696728515Q332.863640834375,123.07468986728516,332.849204034375,122.92810726728516Q332.834766834375,122.78152466728515,332.827539434375,122.63440986728516Q332.820312534375,122.48729566728515,332.820312534375,122.34000396728516Q332.820312534375,122.19271186728515,332.827539934375,122.04559706728516Q332.834767334375,121.89848326728516,332.849204534375,121.75190066728516Q332.863641734375,121.60531806728515,332.885253434375,121.45962046728516Q332.906865634375,121.31392286728516,332.935600734375,121.16946126728516Q332.964335934375,121.02499966728516,333.000124934375,120.88212206728515Q333.035913934375,120.73924496728516,333.078670534375,120.59829566728516Q333.121427034375,120.45734596728515,333.171047734375,120.31866456728515Q333.220668834375,120.17998286728516,333.277034734375,120.04390306728516Q333.333400734375,119.90782356728516,333.396376134375,119.77467326728515Q333.459351534375,119.64152316728516,333.528784234375,119.51162336728515Q333.598217034375,119.38172366728516,333.673939734375,119.25538726728516Q333.749662834375,119.12905096728515,333.831493834375,119.00658226728515Q333.913324334375,118.88411376728516,334.001066234375,118.76580786728516Q334.088808034375,118.64750196728515,334.182249034375,118.53364416728516Q334.275690034375,118.41978596728515,334.374604734375,118.31065006728515Q334.473520234375,118.20151426728516,334.577671034375,118.09736326728516Q334.681822334375,117.99321226728516,334.790958434375,117.89429726728515Q334.900094034375,117.79538216728515,335.013952234375,117.70194126728515Q335.127809534375,117.60850026728515,335.246115734375,117.52075876728516Q335.364421834375,117.43301696728516,335.486889834375,117.35118616728515Q335.609358834375,117.26935529728516,335.735694934375,117.19363218728516Q335.862031934375,117.11790919728516,335.991931934375,117.04847633728515Q336.121831934375,116.97904348728515,336.254981034375,116.91606819728516Q336.388131134375,116.85309284728515,336.524210934375,116.79672673728516Q336.660290734375,116.74036061728516,336.798972134375,116.69073956728515Q336.937654534375,116.64111846728515,337.078604234375,116.59836193728516Q337.219553234375,116.55560540728516,337.362430234375,116.51981642728515Q337.505308234375,116.48402745728515,337.649770234375,116.45529226728516Q337.794231234375,116.42655707928516,337.939929234375,116.40494490428516Q338.085626234375,116.38333271828516,338.232209234375,116.36889560528516Q338.378792234375,116.35445849128516,338.525906234375,116.34723122928516Q338.673020234375,116.34000396728516,338.820312234375,116.34000396728516Q338.967603234375,116.34000396728516,339.114719234375,116.34723122928516Q339.261833234375,116.35445849128516,339.408416234375,116.36889560528516Q339.554998234375,116.38333271828516,339.700695234375,116.40494489628516Q339.846391234375,116.42655707928516,339.990853234375,116.45529226728516Q340.135315234375,116.48402745728515,340.278192234375,116.51981642728515Q340.421070234375,116.55560540728516,340.562019234375,116.59836193728516Q340.702968234375,116.64111846728515,340.841650234375,116.69073953728515Q340.980331234375,116.74036061728516,341.116411234375,116.79672673728516Q341.252491234375,116.85309284728515,341.385641234375,116.91606819728516Q341.518791234375,116.97904354728516,341.648692234375,117.04847639728516Q341.77859123437497,117.11790925728516,341.904928234375,117.19363236728516Q342.031263234375,117.26935541728515,342.153732234375,117.35118626728516Q342.276201234375,117.43301726728515,342.394508234375,117.52075876728516Q342.512813234375,117.60850036728516,342.626673234375,117.70194126728515Q342.740530234375,117.79538216728515,342.849664234375,117.89429716728516Q342.958801234375,117.99321226728516,343.062952234375,118.09736326728516Q343.167103234375,118.20151426728516,343.266020234375,118.31065006728515Q343.364935234375,118.41978596728515,343.458376234375,118.53364416728516Q343.551815234375,118.64750196728515,343.639557234375,118.76580786728516Q343.727299234375,118.88411376728516,343.809129234375,119.00658226728515Q343.89096023437503,119.12905096728515,343.966686234375,119.25538726728516Q344.042408234375,119.38172386728516,344.111841234375,119.51162386728515Q344.181272234375,119.64152336728516,344.244247234375,119.77467346728515Q344.307222234375,119.90782356728516,344.363588234375,120.04390306728516Q344.419956234375,120.17998286728516,344.469578234375,120.31866456728515Q344.519199234375,120.45734596728515,344.561954234375,120.59829566728516Q344.604711234375,120.73924496728516,344.640501234375,120.88212246728516Q344.676288234375,121.02500006728516,344.705024234375,121.16946176728516Q344.733761234375,121.31392286728516,344.755371234375,121.45962046728516Q344.776985234375,121.60531806728515,344.791422234375,121.75190066728516Q344.805858234375,121.89848326728516,344.813083234375,122.04559706728516Q344.820312234375,122.19271186728515,344.820312234375,122.34000396728516ZM345.989990234375,140.34000396728516L345.989990234375,156.67996996728516L345.990490234375,156.67996996728516Q345.990490234375,156.80276496728516,346.002525234375,156.92496496728515Q346.014562234375,157.04716496728514,346.038517234375,157.16759496728514Q346.062473234375,157.28802896728516,346.098118234375,157.40553296728515Q346.133762234375,157.52304096728517,346.180752234375,157.63648196728516Q346.227743234375,157.74993096728517,346.285627234375,157.85822296728514Q346.343509234375,157.96651496728515,346.411730234375,158.06861096728517Q346.479950234375,158.17071496728516,346.557850234375,158.26563296728517Q346.635750234375,158.36055796728516,346.722576234375,158.44737996728514Q346.809404234375,158.53420996728516,346.904323234375,158.61210596728515Q346.999244234375,158.69000196728516,347.101341234375,158.75822496728517Q347.203441234375,158.82644696728516,347.311733234375,158.88433096728517Q347.420028234375,158.94221496728517,347.533472234375,158.98920396728516Q347.646919234375,159.03619796728515,347.764423234375,159.07184196728517Q347.881929234375,159.10748696728515,348.00236123437503,159.13143896728516Q348.122795234375,159.15539596728516,348.244995234375,159.16743096728516Q348.367199234375,159.17946996728517,348.489990234375,159.17946996728517Q348.612783234375,159.17946996728517,348.734985234375,159.16743496728515Q348.857185234375,159.15539596728516,348.977617234375,159.13143896728516Q349.098053234375,159.10748696728515,349.215557234375,159.07184196728517Q349.333061234375,159.03619796728515,349.44650423437497,158.98920396728516Q349.559952234375,158.94221496728517,349.668245234375,158.88433096728517Q349.776539234375,158.82644696728516,349.878635234375,158.75822496728517Q349.980736234375,158.69000196728516,350.075657234375,158.61210596728515Q350.170578234375,158.53420996728516,350.257402234375,158.44737996728514Q350.344230234375,158.36055796728516,350.422128234375,158.26563296728517Q350.500026234375,158.17071496728516,350.568247234375,158.06861096728517Q350.636467234375,157.96651496728515,350.694351234375,157.85822296728514Q350.752235234375,157.74993096728517,350.799225234375,157.63648196728516Q350.846218234375,157.52304096728517,350.881862234375,157.40553296728515Q350.917511234375,157.28802896728516,350.941463234375,157.16759496728514Q350.965420234375,157.04716496728514,350.977455234375,156.92496496728515Q350.989490234375,156.80276496728516,350.989490234375,156.67996996728516L350.989990234375,156.67996996728516L350.989990234375,134.67996996728516Q350.989990234375,132.81601096728517,349.671970234375,131.49798996728515Q348.353950234375,130.17996996728516,346.489990234375,130.17996996728516L331.489990234375,130.17996996728516Q329.626029534375,130.17996996728516,328.308009734375,131.49798996728515Q326.989990234375,132.81600996728517,326.989990234375,134.67996996728516L326.989990234375,156.67996996728516L326.990490198135,156.67996996728516Q326.990490198135,156.80276496728516,327.002525972375,156.92496496728515Q327.014561746375,157.04716496728514,327.038517382375,157.16759496728514Q327.062473021375,157.28802896728516,327.098117814375,157.40553296728515Q327.133762614375,157.52304096728517,327.180753274375,157.63648196728516Q327.227743984375,157.74993096728517,327.285627964375,157.85822296728514Q327.343511994375,157.96651496728515,327.411731834375,158.06861096728517Q327.479951764375,158.17071496728516,327.557850594375,158.26563296728517Q327.635749344375,158.36055796728516,327.722576734375,158.44737996728514Q327.809404254375,158.53420996728516,327.904324174375,158.61210596728515Q327.999244134375,158.69000196728516,328.101342334375,158.75822496728517Q328.203440634375,158.82644696728516,328.311734034375,158.88433096728517Q328.420027334375,158.94221496728517,328.533472734375,158.98920396728516Q328.646918434375,159.03619796728515,328.764423634375,159.07184196728517Q328.881928634375,159.10748696728515,329.002361734375,159.13143896728516Q329.122795134375,159.15539596728516,329.244996534375,159.16743096728516Q329.367198034375,159.17946996728517,329.489990234375,159.17946996728517Q329.612782934375,159.17946996728517,329.734984134375,159.16743496728515Q329.857185334375,159.15539596728516,329.977618234375,159.13143896728516Q330.098051534375,159.10748696728515,330.215556634375,159.07184196728517Q330.333061734375,159.03619796728515,330.446506934375,158.98920396728516Q330.559952734375,158.94221496728517,330.668246234375,158.88433096728517Q330.776539334375,158.82644696728516,330.878637534375,158.75822496728517Q330.980736234375,158.69000196728516,331.075655934375,158.61210596728515Q331.170576134375,158.53420996728516,331.257403334375,158.44737996728514Q331.344231634375,158.36055796728516,331.422130134375,158.26563296728517Q331.500028634375,158.17071496728516,331.568248234375,158.06861096728517Q331.636468434375,157.96651496728515,331.694352134375,157.85822296728514Q331.752236334375,157.74993096728517,331.799226734375,157.63648196728516Q331.846217634375,157.52304096728517,331.881862634375,157.40553296728515Q331.917507134375,157.28802896728516,331.941463034375,157.16759496728514Q331.965418834375,157.04716496728514,331.977454634375,156.92496496728515Q331.989490534375,156.80276496728516,331.989490534375,156.67996996728516L331.989990234375,156.67996996728516L331.989990234375,140.34000396728516L332.489990234375,140.34000396728516L332.489990234375,157.67996996728516L332.500000034375,157.67996996728516L332.500000034375,177.34000396728516L332.500599834375,177.34000396728516Q332.500599834375,177.48735796728516,332.515043234375,177.63399496728516Q332.529485734375,177.78063996728514,332.558232334375,177.92515596728515Q332.586979434375,178.06967896728514,332.629752634375,178.21068596728514Q332.672526334375,178.35169196728515,332.728914734375,178.48782396728515Q332.785304034375,178.62396196728514,332.854764934375,178.75391396728514Q332.924225834375,178.88386496728515,333.006089234375,179.00637796728515Q333.087953534375,179.12889896728515,333.181431734375,179.24280196728515Q333.274910934375,179.35670896728516,333.379103634375,179.46089896728515Q333.483296834375,179.56509396728515,333.597200834375,179.65856896728516Q333.711104434375,179.75204896728516,333.833621934375,179.83390796728514Q333.956140534375,179.91577496728516,334.086092434375,179.98523696728515Q334.216044434375,180.05469496728517,334.352178534375,180.11107996728515Q334.488313634375,180.16747296728516,334.629320134375,180.21025096728516Q334.770326634375,180.25302096728515,334.914845434375,180.28176896728516Q335.059366234375,180.31051996728516,335.206007034375,180.32496596728515Q335.352649734375,180.33940496728516,335.500000034375,180.33940496728516Q335.647352234375,180.33940496728516,335.793993034375,180.32496596728515Q335.940634734375,180.31051996728516,336.085153534375,180.28176896728516Q336.229673434375,180.25302896728516,336.370679834375,180.21025096728516Q336.511685334375,180.16747696728515,336.647819534375,180.11108396728514Q336.783954634375,180.05469496728517,336.91390703437503,179.98523696728515Q337.043859234375,179.91577896728515,337.166376234375,179.83391196728516Q337.288894234375,179.75205196728515,337.402798234375,179.65857296728515Q337.516702234375,179.56509396728515,337.620895234375,179.46089896728515Q337.725088234375,179.35670896728516,337.818566234375,179.24280596728516Q337.912045234375,179.12889896728515,337.993909234375,179.00637796728515Q338.075773234375,178.88386496728515,338.145233234375,178.75390996728515Q338.214695234375,178.62395896728515,338.271083234375,178.48781996728516Q338.327472234375,178.35168496728517,338.37024723437503,178.21067796728516Q338.413021234375,178.06967496728515,338.441767234375,177.92515596728515Q338.470514234375,177.78063996728514,338.484957234375,177.63399496728516Q338.499400234375,177.48735796728516,338.499400234375,177.34000396728516L338.500000234375,177.34000396728516L338.500000234375,157.67996996728516L339.500000234375,157.67996996728516L339.500000234375,177.34000396728516L339.500600234375,177.34000396728516Q339.500600234375,177.48735796728516,339.515042234375,177.63399496728516Q339.529485234375,177.78063996728514,339.558231234375,177.92515596728515Q339.586979234375,178.06967896728514,339.629752234375,178.21068596728514Q339.672525234375,178.35169196728515,339.728913234375,178.48782396728515Q339.785303234375,178.62396196728514,339.854764234375,178.75391396728514Q339.924224234375,178.88386496728515,340.006087234375,179.00637796728515Q340.087951234375,179.12889896728515,340.181431234375,179.24280196728515Q340.274910234375,179.35670896728516,340.379102234375,179.46089896728515Q340.483295234375,179.56509396728515,340.597199234375,179.65856896728516Q340.711103234375,179.75204896728516,340.833620234375,179.83390796728514Q340.956138234375,179.91577496728516,341.086091234375,179.98523696728515Q341.216043234375,180.05469496728517,341.352177234375,180.11107996728515Q341.488313234375,180.16747296728516,341.629320234375,180.21025096728516Q341.770326234375,180.25302096728515,341.914845234375,180.28176896728516Q342.059366234375,180.31051996728516,342.206008234375,180.32496596728515Q342.352649234375,180.33940496728516,342.500000234375,180.33940496728516Q342.647351234375,180.33940496728516,342.793993234375,180.32496596728515Q342.940634234375,180.31051996728516,343.085153234375,180.28176896728516Q343.229673234375,180.25302896728516,343.370678234375,180.21025096728516Q343.511684234375,180.16747696728515,343.647819234375,180.11108396728514Q343.783954234375,180.05469496728517,343.913906234375,179.98523696728515Q344.043857234375,179.91577896728515,344.166376234375,179.83391196728516Q344.288894234375,179.75205196728515,344.402799234375,179.65857296728515Q344.51670423437497,179.56509396728515,344.620895234375,179.46089896728515Q344.725090234375,179.35670896728516,344.818567234375,179.24280596728516Q344.912044234375,179.12889896728515,344.993908234375,179.00637796728515Q345.075773234375,178.88386496728515,345.145233234375,178.75390996728515Q345.214695234375,178.62395896728515,345.271082234375,178.48781996728516Q345.327472234375,178.35168496728517,345.370245234375,178.21067796728516Q345.413021234375,178.06967496728515,345.441767234375,177.92515596728515Q345.470516234375,177.78063996728514,345.484958234375,177.63399496728516Q345.499401234375,177.48735796728516,345.499401234375,177.34000396728516L345.500000234375,177.34000396728516L345.500000234375,142.34000396728516L345.489990234375,142.34000396728516L345.489990234375,140.34000396728516L345.989990234375,140.34000396728516Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><rect x="355.989990234375" y="116.34000396728516" width="3" height="64" rx="0" fill="currentColor" fill-opacity="1"/><path d="M338.820312234375,128.32999420166016C342.134022234375,128.32999420166016,344.820312234375,125.64370350166016,344.820312234375,122.32999420166016C344.820312234375,119.01628490166016,342.134022234375,116.32999420166016,338.820312234375,116.32999420166016C335.506603234375,116.32999420166016,332.820312534375,119.01628490166016,332.820312534375,122.32999420166016C332.820312534375,125.64370350166016,335.506603234375,128.32999420166016,338.820312234375,128.32999420166016ZM358.989990234375,116.32999420166016L355.989990234375,116.32999420166016L355.989990234375,180.32999420166016L358.989990234375,180.32999420166016L358.989990234375,116.32999420166016ZM378.839599234375,128.66007220166017C382.153309234375,128.66007220166017,384.839599234375,125.97378160166016,384.839599234375,122.66007230166015C384.839599234375,119.34636310166016,382.153309234375,116.66007232166015,378.839599234375,116.66007232166015C375.52589023437497,116.66007232166015,372.839599234375,119.34636310166016,372.839599234375,122.66007230166015C372.839599234375,125.97378160166016,375.52589023437497,128.66007220166017,378.839599234375,128.66007220166017ZM389.490116234375,157.51442720166017L385.339599234375,146.10050920166015L385.339599234375,139.66007220166017L384.839599234375,139.66007220166017L384.839599234375,146.92115820166015L391.839599234375,167.66007220166017L384.839599234375,167.66007220166017L384.839000234375,177.66007220166017C384.839000234375,179.31659720166016,383.496124234375,180.65947720166014,381.839599234375,180.65947720166014C380.183075234375,180.65947720166014,378.840198234375,179.31659720166016,378.839599234375,177.66007220166017L378.839599234375,167.66007220166017L377.839599234375,167.66007220166017L377.839000234375,177.66007220166017C377.839000234375,179.31659720166016,376.496124234375,180.65947720166014,374.839599234375,180.65947720166014C373.183075234375,180.65947720166014,371.840198234375,179.31659720166016,371.839599234375,177.66007220166017L371.839599234375,167.66007220166017L365.839599234375,167.66007220166017L371.839599234375,147.25547820166017L371.839599234375,139.66007220166017L371.339599234375,139.66007220166017L371.339599234375,146.10050920166015L367.188614234375,157.51425920166017C366.829422234375,158.50203320166014,365.890655234375,159.15957220166015,364.839599234375,159.15957220166015C363.459163234375,159.15957220166015,362.340099234375,158.04050820166015,362.340099234375,156.66007220166017C362.340099234375,156.36874820166014,362.39102923437497,156.07967020166015,362.490116234375,155.80571720166017L366.339599234375,145.21963520166017L366.339599234375,134.66007220166017Q366.339599234375,132.79611220166015,367.657619234375,131.47809220166016Q368.975639234375,130.16007220166017,370.839599234375,130.16007220166017L385.839599234375,130.16007220166017Q387.703560234375,130.16007220166017,389.021580234375,131.47809220166016Q390.339599234375,132.79611220166015,390.339599234375,134.66007220166017L390.339599234375,145.21963520166017L394.188614234375,155.80588520166015C394.288170234375,156.07967020166015,394.339096234375,156.36874820166014,394.339096234375,156.66007220166017C394.339096234375,158.04050820166015,393.220032234375,159.15957220166015,391.839599234375,159.15957220166015C390.78854323437497,159.15957220166015,389.849777234375,158.50203320166014,389.490116234375,157.51442720166017ZM345.989990234375,156.66996020166016L345.989990234375,140.32999420166016L345.489990234375,140.32999420166016L345.489990234375,142.32999420166016L345.500000234375,142.32999420166016L345.499401234375,177.32999420166016C345.499401234375,178.98651920166014,344.156523234375,180.32939920166015,342.500000234375,180.32939920166015C340.843477234375,180.32939920166015,339.500600234375,178.98651920166014,339.500000234375,177.32999420166016L339.500000234375,157.66996020166016L338.500000234375,157.66996020166016L338.499400234375,177.32999420166016C338.499400234375,178.98651920166014,337.156523234375,180.32939920166015,335.500000034375,180.32939920166015C333.843477234375,180.32939920166015,332.500599834375,178.98651920166014,332.500000034375,177.32999420166016L332.500000034375,157.66996020166016L332.489990234375,157.66996020166016L332.489990234375,140.32999420166016L331.989990234375,140.32999420166016L331.989490534375,156.66996020166016C331.989490534375,158.05039620166016,330.870426134375,159.16946020166017,329.489990234375,159.16946020166017C328.109554334375,159.16946020166017,326.990489959715,158.05039620166016,326.989990234375,156.66996020166016L326.989990234375,134.66996020166016Q326.989990234375,132.80600020166017,328.308010134375,131.48798020166015Q329.626029934375,130.16996020166016,331.489990234375,130.16996020166016L346.489990234375,130.16996020166016Q348.353950234375,130.16996020166016,349.671970234375,131.48798020166015Q350.989990234375,132.80600120166017,350.989990234375,134.66996020166016L350.989490234375,156.66996020166016C350.989490234375,158.05039620166016,349.870426234375,159.16946020166017,348.489990234375,159.16946020166017C347.109554234375,159.16946020166017,345.990490234375,158.05039620166016,345.989990234375,156.66996020166016Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g></g></svg>\n',
  'stairs-down':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_87_0922"><rect x="-2.5" y="-2.5" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g clip-path="url(#master_svg0_87_0922)"><path d="M16.638589765625,74.3399658203125L6.010009765625,74.3399658203125L6.010009765625,78.3399658203125L20.638589765625,78.3399658203125L20.638589765625,74.5066528203125L30.423013765625,74.5066528203125L30.423013765625,70.6732788203125L40.207206765625,70.6732788203125L40.207206765625,66.8399658203125L49.566444765625,66.8399658203125L49.566444765625,63.006652820312496L59.350867765625,63.006652820312496L59.350867765625,59.173278820312504L69.135059765625,59.173278820312504L69.135059765625,55.3399658203125L79.010009765625,55.3399658203125L79.010009765625,51.3399658203125L65.135059765625,51.3399658203125L65.135059765625,55.1732788203125L55.350867765625,55.1732788203125L55.350867765625,59.006652820312496L45.566444765625,59.006652820312496L45.566444765625,62.8399658203125L36.207206765625,62.8399658203125L36.207206765625,66.6732788203125L26.423013765625,66.6732788203125L26.423013765625,70.5066528203125L16.638589765625,70.5066528203125L16.638589765625,74.3399658203125Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><g transform="matrix(1,2.3107929791876813e-8,2.3107929791876813e-8,1,-5.432676566385908e-7,-7.318263328670582e-7)"><path d="M37.612438675,21.915386665625L29.744518775,31.415386665625L29.744903675,31.415705665625Q29.606711375,31.582563365625,29.499290475,31.770711865625Q29.391869575,31.958858465625,29.318424175,32.162684465625Q29.244979375,32.366509465625,29.207700775,32.579932165624996Q29.170422075,32.793354965625,29.170421875,33.010009765625Q29.170421875,33.132802965625004,29.182457475,33.255003965625Q29.194493275,33.377204865625,29.218449075,33.497637765625Q29.242404675,33.618070765625,29.278049475,33.735576765625Q29.313694475,33.853080765625,29.360685075,33.966525765625Q29.407675775,34.079972765625,29.465559975,34.188264765625Q29.523443975,34.296558765625,29.591663875000002,34.398656765625Q29.659883475,34.500755765625,29.737782375000002,34.595676765625Q29.815681075,34.690595765625,29.902508575,34.777422765625Q29.989335975,34.864250765625,30.084255975,34.942149765625004Q30.179175875,35.020047765625,30.281274175,35.088267765625Q30.383372475,35.156488765625,30.491665875,35.214372765625Q30.599959275,35.272256765625,30.713404775,35.319246765624996Q30.826850235,35.366237765625,30.944355365,35.401881765625Q31.061860505,35.437526765625,31.182293685,35.461481765625Q31.302726775,35.485439765625,31.424928035,35.497474765625Q31.547129315,35.509509765625,31.669921875,35.509509765625Q31.945694595,35.509509765625,32.214834155,35.449389765625Q32.483973745,35.389268765625,32.733532775,35.271918765625Q32.983091875,35.154569765625,33.201065075,34.985635765625Q33.419038275,34.816702765624996,33.594939875,34.604313765625L33.595324975,34.604633765624996L37.037841775000004,30.448019065625L37.037841775000004,59.009643765625L37.038341475,59.009643765625Q37.038341475,59.132438765625,37.050377875,59.254638765625Q37.062413175,59.376838765625,37.086368575,59.497268765625Q37.110324375,59.617706765625,37.145968875,59.735206765625Q37.181613875,59.852714765625,37.228604275,59.966155765625Q37.275595175,60.079604765625,37.333478975,60.187896765625Q37.391363175,60.296188765625,37.459582375,60.398284765625Q37.527802475,60.500388765625,37.605701475000004,60.595306765625Q37.683600475,60.690227765625,37.770427675,60.777053765625Q37.857255975,60.863883765625,37.952175575,60.941779765625Q38.047095775,61.019679765625,38.149193775,61.087897765625Q38.251292275,61.156120765625,38.359585775,61.214004765625Q38.467878375,61.271888765625,38.581323575,61.318877765625Q38.694769875,61.365867765625,38.812274975,61.401511765625Q38.929779975,61.437156765625,39.050212875,61.461112765625Q39.170646675,61.485069765625,39.292848075,61.497108765625Q39.415049575,61.509143765625,39.537841775000004,61.509143765625Q39.660634075,61.509143765625,39.782834975,61.497108765625Q39.905036975,61.485069765625,40.025468875,61.461112765625Q40.145902675,61.437156765625,40.263407674999996,61.401511765625Q40.380912775,61.365867765625,40.494358075,61.318877765625Q40.607803375,61.271888765625,40.716096875,61.214004765625Q40.824390375,61.156120765625,40.926488875000004,61.087897765625Q41.028587375,61.019679765625,41.123508475,60.941779765625Q41.218427675,60.863883765625,41.305254975,60.777053765625Q41.392083174999996,60.690227765625,41.469982175,60.595306765625Q41.547880175,60.500388765625,41.616099375,60.398284765625Q41.684319875,60.296188765625,41.742203875,60.187896765625Q41.800087875,60.079604765625,41.847077875,59.966155765625Q41.894069875,59.852714765625,41.929713875,59.735206765625Q41.965359875000004,59.617706765625,41.989314875,59.497268765625Q42.013270875,59.376838765625,42.025306875,59.254638765625Q42.037341874999996,59.132438765625,42.037341874999996,59.009643765625L42.037840875,59.009643765625L42.037840875,49.845943765625Q42.688472875,50.492982765625,43.549660875,50.961850765625L50.444472875,54.715688765625L50.444711874999996,54.715251765625Q50.719754875,54.864997765625,51.023240875,54.942260765625Q51.326726875,55.019519765625,51.639892875,55.019519765625Q51.762687875,55.019519765625,51.884887875000004,55.007484765625Q52.007089875,54.995448765625,52.127521875,54.971488765625Q52.247954875000005,54.947536765625,52.365459875,54.911891765625Q52.482963874999996,54.876247765624996,52.596406875,54.829253765625Q52.709853875,54.782264765625,52.818147875,54.724380765625Q52.926440875,54.666496765625,53.028537875,54.598273765624995Q53.130637875000005,54.530055765625,53.225558875000004,54.452155765625Q53.320479875000004,54.374259765625,53.407304875,54.287429765625Q53.494132875,54.200603765625004,53.572030874999996,54.105684765625Q53.649928875,54.010764765625,53.718148875,53.908664765625005Q53.786368875,53.806567765625005,53.844253875,53.698272765625Q53.902137875,53.589980765625,53.949126875000005,53.476533765625Q53.996120875,53.363090765625,54.031764875,53.245586765625Q54.067411875000005,53.128080765625,54.091365875,53.007644765625Q54.115321875,52.887214765625004,54.127357875,52.765012765625Q54.139392875,52.642814765625005,54.139392875,52.520019765625Q54.139388875,52.352262765625,54.116973875,52.186013765625Q54.094556874999995,52.019763765625,54.050128875,51.858005765624995Q54.005694875,51.696239765624995,53.940045874999996,51.541866765625Q53.874398875,51.387492765625,53.788713875,51.243278765625Q53.703021875000005,51.099055765624996,53.598830875000004,50.967582765625Q53.494638875,50.836106765625004,53.373813874999996,50.719737765625Q53.252986875000005,50.603362765625,53.117692875,50.504180765625Q52.982402875,50.404998765624995,52.835071875,50.324786765625L52.835311875,50.324346765624995L45.940497875,46.570508765625Q45.429586875,46.292344765625,45.239812875,45.742444765624995Q45.050038875,45.192544765625,45.280644875,44.658477765625L47.935065875,38.511062765625L47.394211874999996,35.738905765625L42.037840875,30.463114765625L42.037840875,23.510009765625L37.612438675,21.915386665625ZM42.037840875,37.481196765625L42.037840875,39.555587765625L42.666277875,38.100179765625L42.037840875,37.481196765625Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><ellipse cx="52.169921875" cy="12.510009765625" rx="5.5" ry="5.5" fill="currentColor" fill-opacity="1" transform="matrix(-1,0,0,1,93.33984375,0)"/><path d="M36.010009765625 24.3399658203125C36.010009765625 21.578542071158534 38.24858601647103 19.3399658203125 41.010009765625 19.3399658203125L42.010010719299316 19.3399658203125C45.323719218284076 19.3399658203125 48.010010719299316 22.02625732132774 48.010010719299316 25.3399658203125L48.010010719299316 38.3399658203125C48.010010719299316 39.44453531997409 47.1145802189609 40.3399658203125 46.010010719299316 40.3399658203125L38.010009765625 40.3399658203125C36.90544026596341 40.3399658203125 36.010009765625 39.44453531997409 36.010009765625 38.3399658203125Z" fill="currentColor" fill-opacity="1" transform="matrix(1,7.526111289735127e-9,7.526111289735127e-9,1,-1.4555473626387538e-7,-2.7101534172402353e-7)"/></g></svg>\n',
  'stairs-two-way':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_79_0824"><rect x="-2.5" y="-2.5" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g clip-path="url(#master_svg0_79_0824)"><path d="M16.638589765625,74.3399658203125L6.010009765625,74.3399658203125L6.010009765625,78.3399658203125L20.638589765625,78.3399658203125L20.638589765625,74.5066528203125L30.423013765625,74.5066528203125L30.423013765625,70.6732788203125L40.207206765625,70.6732788203125L40.207206765625,66.8399658203125L49.566444765625,66.8399658203125L49.566444765625,63.006652820312496L59.350867765625,63.006652820312496L59.350867765625,59.173278820312504L69.135059765625,59.173278820312504L69.135059765625,55.3399658203125L79.010009765625,55.3399658203125L79.010009765625,51.3399658203125L65.135059765625,51.3399658203125L65.135059765625,55.1732788203125L55.350867765625,55.1732788203125L55.350867765625,59.006652820312496L45.566444765625,59.006652820312496L45.566444765625,62.8399658203125L36.207206765625,62.8399658203125L36.207206765625,66.6732788203125L26.423013765625,66.6732788203125L26.423013765625,70.5066528203125L16.638589765625,70.5066528203125L16.638589765625,74.3399658203125Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><g transform="matrix(1,2.3107929791876813e-8,2.3107929791876813e-8,1,-6.35699375806098e-7,-5.007470349482901e-7)"><path d="M27.612438675,25.915386665625L19.744518775,35.415386665625L19.744903675,35.415705665625Q19.606711375,35.582563365625,19.499290475,35.770711865625Q19.391869575,35.958858465625,19.318424175,36.162684465625Q19.244979375,36.366509465625,19.207700775,36.579932165624996Q19.170422075,36.793354965625,19.170421875,37.010009765625Q19.170421875,37.132802965625004,19.182457475,37.255003965625Q19.194493275,37.377204865625,19.218449075,37.497637765625Q19.242404675,37.618070765625,19.278049475,37.735576765625Q19.313694475,37.853080765625,19.360685075,37.966525765625Q19.407675775,38.079972765625,19.465559975,38.188264765625Q19.523443975,38.296558765625,19.591663875000002,38.398656765625Q19.659883475,38.500755765625,19.737782375000002,38.595676765625Q19.815681075,38.690595765625,19.902508575,38.777422765625Q19.989335975,38.864250765625,20.084255975,38.942149765625004Q20.179175875,39.020047765625,20.281274175,39.088267765625Q20.383372475,39.156488765625,20.491665875,39.214372765625Q20.599959275,39.272256765625,20.713404775,39.319246765624996Q20.826850235,39.366237765625,20.944355365,39.401881765625Q21.061860505,39.437526765625,21.182293685,39.461481765625Q21.302726775,39.485439765625,21.424928035,39.497474765625Q21.547129315,39.509509765625,21.669921875,39.509509765625Q21.945694595,39.509509765625,22.214834155,39.449389765625Q22.483973745,39.389268765625,22.733532775,39.271918765625Q22.983091875,39.154569765625,23.201065075,38.985635765625Q23.419038275,38.816702765624996,23.594939875,38.604313765625L23.595324975,38.604633765624996L27.037841775,34.448019065625L27.037841775,63.009643765625L27.038341475,63.009643765625Q27.038341475,63.132438765625,27.050377875,63.254638765625Q27.062413175,63.376838765625,27.086368575,63.497268765625Q27.110324375,63.617706765625,27.145968875,63.735206765625Q27.181613875,63.852714765625,27.228604275000002,63.966155765625Q27.275595175,64.07960476562499,27.333478975,64.187896765625Q27.391363175000002,64.296188765625,27.459582375,64.398284765625Q27.527802475,64.50038876562499,27.605701475,64.595306765625Q27.683600475,64.690227765625,27.770427675,64.777053765625Q27.857255975,64.86388376562499,27.952175575,64.941779765625Q28.047095775,65.019679765625,28.149193775,65.087897765625Q28.251292275,65.15612076562499,28.359585775,65.21400476562499Q28.467878374999998,65.271888765625,28.581323575,65.31887776562499Q28.694769875,65.365867765625,28.812274975,65.401511765625Q28.929779975,65.43715676562499,29.050212875,65.461112765625Q29.170646675,65.485069765625,29.292848075000002,65.497108765625Q29.415049575,65.509143765625,29.537841775,65.509143765625Q29.660634075,65.509143765625,29.782834975,65.497108765625Q29.905036975,65.485069765625,30.025468875,65.461112765625Q30.145902675000002,65.43715676562499,30.263407675,65.401511765625Q30.380912775,65.365867765625,30.494358075,65.31887776562499Q30.607803375,65.271888765625,30.716096874999998,65.21400476562499Q30.824390375,65.15612076562499,30.926488875,65.087897765625Q31.028587375,65.019679765625,31.123508475,64.941779765625Q31.218427675,64.86388376562499,31.305254975,64.777053765625Q31.392083175,64.690227765625,31.469982175,64.595306765625Q31.547880175,64.50038876562499,31.616099374999997,64.398284765625Q31.684319875,64.296188765625,31.742203875,64.187896765625Q31.800087875,64.07960476562499,31.847077875,63.966155765625Q31.894069875,63.852714765625,31.929713874999997,63.735206765625Q31.965359875,63.617706765625,31.989314874999998,63.497268765625Q32.013270875,63.376838765625,32.025306875,63.254638765625Q32.037341874999996,63.132438765625,32.037341874999996,63.009643765625L32.037840875,63.009643765625L32.037840875,53.845943765625Q32.688472875,54.492982765625,33.549660875,54.961850765625L40.444472875,58.715688765625L40.444711874999996,58.715251765625Q40.719754875,58.864997765625,41.023240875,58.942260765625Q41.326726875,59.019519765625,41.639892875,59.019519765625Q41.762687875,59.019519765625,41.884887875000004,59.007484765625Q42.007089875,58.995448765625,42.127521875,58.971488765625Q42.247954875000005,58.947536765625,42.365459875,58.911891765625Q42.482963874999996,58.876247765624996,42.596406875,58.829253765625Q42.709853875,58.782264765625,42.818147875,58.724380765625Q42.926440875,58.666496765625,43.028537875,58.598273765624995Q43.130637875000005,58.530055765625,43.225558875000004,58.452155765625Q43.320479875000004,58.374259765625,43.407304875,58.287429765625Q43.494132875,58.200603765625004,43.572030874999996,58.105684765625Q43.649928875,58.010764765625,43.718148875,57.908664765625005Q43.786368875,57.806567765625005,43.844253875,57.698272765625Q43.902137875,57.589980765625,43.949126875000005,57.476533765625Q43.996120875,57.363090765625,44.031764875,57.245586765625Q44.067411875000005,57.128080765625,44.091365875,57.007644765625Q44.115321875,56.887214765625004,44.127357875,56.765012765625Q44.139392875,56.642814765625005,44.139392875,56.520019765625Q44.139388875,56.352262765625,44.116973875,56.186013765625Q44.094556874999995,56.019763765625,44.050128875,55.858005765624995Q44.005694875,55.696239765624995,43.940045874999996,55.541866765625Q43.874398875,55.387492765625,43.788713875,55.243278765625Q43.703021875000005,55.099055765624996,43.598830875000004,54.967582765625Q43.494638875,54.836106765625004,43.373813874999996,54.719737765625Q43.252986875000005,54.603362765625,43.117692875,54.504180765625Q42.982402875,54.404998765624995,42.835071875,54.324786765625L42.835311875,54.324346765624995L35.940497875,50.570508765625Q35.429586875,50.292344765625,35.239812875,49.742444765624995Q35.050038875,49.192544765625,35.280644875,48.658477765625L37.935065875,42.511062765625L37.394211874999996,39.738905765625L32.037840875,34.463114765625L32.037840875,27.510009765625L27.612438675,25.915386665625ZM32.037840875,41.481196765625L32.037840875,43.555587765625L32.666277875,42.100179765625L32.037840875,41.481196765625Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><ellipse cx="42.169921875" cy="16.510009765625" rx="5.5" ry="5.5" fill="currentColor" fill-opacity="1" transform="matrix(-1,0,0,1,73.33984375,0)"/><path d="M26.010009765625 28.3399658203125C26.010009765625 25.578542071158534 28.248586016471034 23.3399658203125 31.010009765625 23.3399658203125L32.010010719299316 23.3399658203125C35.323719218284076 23.3399658203125 38.010010719299316 26.02625732132774 38.010010719299316 29.3399658203125L38.010010719299316 42.3399658203125C38.010010719299316 43.44453531997409 37.1145802189609 44.3399658203125 36.010010719299316 44.3399658203125L28.010009765625 44.3399658203125C26.905440265963414 44.3399658203125 26.010009765625 43.44453531997409 26.010009765625 42.3399658203125Z" fill="currentColor" fill-opacity="1" transform="matrix(1,7.526111289735127e-9,7.526111289735127e-9,1,-1.756591814228159e-7,-1.9575422882667226e-7)"/><g transform="matrix(-1,2.3107929791876813e-8,2.3107929791876813e-8,1,128.27978470541404,-0.0000014821401350673113)"><path d="M74.507812578125,38.394223765625L74.507812578125,56.009647765625L74.508312578125,56.009647765625Q74.508312578125,56.132438765625,74.520348578125,56.254638765625Q74.532383578125,56.376838765625,74.556339578125,56.497268765625Q74.580295578125,56.617702765625,74.615939578125,56.735206765625Q74.651584578125,56.852714765625,74.698573578125,56.966155765625Q74.745565578125,57.079604765625,74.803449578125,57.187896765625Q74.861333578125,57.296188765625,74.929552578125,57.398288765625Q74.997774578125,57.500388765625,75.075672578125,57.595306765625Q75.153572578125,57.690227765625,75.240398578125,57.777053765625Q75.32722657812499,57.863883765625,75.422145578125,57.941779765625Q75.517064578125,58.019679765625,75.619163578125,58.087897765625Q75.721261578125,58.156120765625,75.829556578125,58.214004765625Q75.937848578125,58.271888765625,76.051294578125,58.318877765625Q76.164740578125,58.365871765625,76.282245578125,58.401515765625Q76.399750578125,58.437160765625,76.520183578125,58.461112765625Q76.640617578125,58.485069765625,76.762818578125,58.497108765625Q76.885020578125,58.509143765625,77.007812578125,58.509143765625Q77.130605578125,58.509143765625,77.252805578125,58.497108765625Q77.37500757812501,58.485069765625,77.495439578125,58.461112765625Q77.615873578125,58.437160765625,77.733378578125,58.401515765625Q77.850883578125,58.365871765625,77.964327578125,58.318877765625Q78.077773578125,58.271888765625,78.186067578125,58.214004765625Q78.294361578125,58.156120765625,78.39645857812499,58.087897765625Q78.498557578125,58.019679765625,78.593478578125,57.941779765625Q78.688398578125,57.863883765625,78.775224578125,57.777053765625Q78.862052578125,57.690227765625,78.939951578125,57.595306765625Q79.017850578125,57.500385765625,79.086069578125,57.398284765625Q79.154291578125,57.296188765625,79.212174578125,57.187896765625Q79.270058578125,57.079604765625,79.317047578125,56.966155765625Q79.364040578125,56.852714765625,79.399684578125,56.735206765625Q79.43532957812499,56.617702765625,79.459283578125,56.497268765625Q79.483241578125,56.376838765625,79.495277578125,56.254638765625Q79.50731357812501,56.132438765625,79.507312578125,56.009643765625L79.507812578125,56.009647765625L79.507812578125,27.435080565625Q79.507812578125,25.508460065625002,78.484829578125,23.919872265625Q77.529446578125,22.436258065625,75.936626578125,21.632318065625Q74.343807578125,20.828377865625,72.582784678125,20.940947365625Q70.697160278125,21.061482065625,69.147180078125,22.205785765625L62.655034078125,26.998743065625L62.655330778125,26.999145065625Q62.537706578125,27.085983265625,62.431009078125,27.185942665625Q62.324311478125,27.285902965625,62.229995978125,27.397621165625Q62.135680478124996,27.509338865625,62.055033178125,27.631291365625Q61.974386178125,27.753244365625,61.908507378125,27.883768065625Q61.842628678125,28.014291765625,61.792417078125,28.151605565624997Q61.742205178125,28.288919465625,61.708345178125,28.431151365625Q61.674485178124996,28.573383365625,61.657438978125,28.718593565625Q61.640392778125,28.863802865625,61.640392578125,29.010009765625Q61.640392578125,29.132802965625,61.652428178125,29.255003965625Q61.664463978125,29.377204865625,61.688419778125,29.497637765625Q61.712375378125,29.618070765625,61.748020178125,29.735576765624998Q61.783665178125,29.853080765625002,61.830655778125,29.966525765625Q61.877646478125,30.079972765625,61.935530678125,30.188264765625Q61.993414678125,30.296558765625,62.061634578125,30.398656765625Q62.129854178125,30.500755765625,62.207753078125,30.595676765625Q62.285651778125,30.690595765624998,62.372479278125,30.777422765624998Q62.459306678125,30.864250765625002,62.554226678125,30.942149765625Q62.649146578125,31.020047765625,62.751244878125,31.088267765624998Q62.853343178125,31.156488765625,62.961636578125,31.214372765625Q63.069929978125,31.272256765625002,63.183375478125,31.319246765625Q63.296820938125,31.366237765625,63.414326068125,31.401881765625Q63.531831208125,31.437526765625,63.652264388125,31.461481765625003Q63.772697478125,31.485439765625,63.894898738125,31.497474765625Q64.017100018125,31.509509765624998,64.139892578125,31.509509765624998Q64.540665328125,31.509509765624998,64.921347378125,31.384210765625Q65.302029478125,31.258910765625,65.624453878125,31.020874765625003L65.624751078125,31.021277765625L72.11689707812499,26.228320565625Q72.859572378125,25.680025565625,73.683691978125,26.095981165625Q74.507812578125,26.511938065625,74.507812578125,27.435080565625L74.507812578125,31.447646765625002L66.127081178125,39.530595765625Q64.139404199435,41.447652765625,64.139404817455,44.209153765625004L64.139404353945,44.209153765625004L64.139404353945,51.009643765625L64.139904260635,51.009643765625Q64.139904260636,51.132438765625,64.151940035125,51.254638765625Q64.163975809125,51.376838765624996,64.187931444125,51.497268765625Q64.211887084125,51.617702765625,64.247531888125,51.735206765625Q64.283176678125,51.852714765625,64.330167358125,51.966155765625Q64.377158048125,52.079604765625,64.435042058125,52.187896765625Q64.492926088125,52.296188765625,64.561145958125,52.398284765625Q64.629365858125,52.500388765625,64.707264658125,52.595306765625Q64.785163398125,52.690231765625,64.871990858125,52.777053765625Q64.958818378125,52.863883765625,65.053738358125,52.941779765625Q65.148658278125,53.019679765625,65.250756478125,53.087897765625Q65.352854878125,53.156120765625,65.461148278125,53.214004765625Q65.569441578125,53.271888765625,65.682886978125,53.318877765625Q65.796332578125,53.365867765625,65.913837678125,53.401511765625Q66.031342878125,53.437156765625,66.151775878125,53.461112765625Q66.272209178125,53.485069765625,66.394410578125,53.497108765625Q66.51661207812501,53.509143765625,66.639404278125,53.509143765625Q66.762196978125,53.509143765625,66.88439847812501,53.497108765625Q67.006599378125,53.485069765625,67.127032278125,53.461112765625Q67.247465578125,53.437156765625,67.364970878125,53.401511765625Q67.482475978125,53.365867765625,67.595921278125,53.318877765625Q67.709366778125,53.271888765625,67.817660378125,53.214004765625Q67.925953578125,53.156120765625,68.028051578125,53.087897765625Q68.130150278125,53.019679765625,68.225069978125,52.941779765625Q68.319990178125,52.863883765625,68.406817478125,52.777053765625Q68.493645178125,52.690231765625,68.571543678125,52.595306765625Q68.649442678125,52.500388765625,68.717662378125,52.398284765625Q68.785882478125,52.296188765625,68.84376667812501,52.187896765625Q68.901650478125,52.079604765625,68.948640778125,51.966155765625Q68.99563217812499,51.852714765625,69.031276678125,51.735206765625Q69.066921678125,51.617702765625,69.090877078125,51.497268765625Q69.114832878125,51.376838765624996,69.126869178125,51.254638765625Q69.138904578125,51.132438765625,69.138904578125,51.009643765625L69.139404278125,51.009643765625L69.139404278125,44.209153765625004Q69.139404778125,43.571883765625,69.598101578125,43.129483765625L74.507812578125,38.394223765625Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><ellipse cx="52.639892578125" cy="11.510009765625" rx="5.5" ry="5.5" fill="currentColor" fill-opacity="1"/><path d="M59.010009765625 22.3399658203125C59.010009765625 20.130826820989327 60.80087076630183 18.3399658203125 63.010009765625 18.3399658203125L66.01001071929932 18.3399658203125C68.77143446845328 18.3399658203125 71.01001071929932 20.578542071158534 71.01001071929932 23.3399658203125L71.01001071929932 33.3399658203125C71.01001071929932 36.65367431929726 68.32371921828408 39.3399658203125 65.01001071929932 39.3399658203125L61.010009765625 39.3399658203125C59.90544026596341 39.3399658203125 59.010009765625 38.44453531997409 59.010009765625 37.3399658203125Z" fill="currentColor" fill-opacity="1" transform="matrix(-1,7.526111289735127e-9,7.526111289735127e-9,1,118.02001939322138,-4.4411590138793144e-7)"/></g></svg>\n',
  'stairs-up':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_87_0957"><rect x="-2.5" y="-2.5" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g clip-path="url(#master_svg0_87_0957)"><path d="M16.638589765625,74.3399658203125L6.010009765625,74.3399658203125L6.010009765625,78.3399658203125L20.638589765625,78.3399658203125L20.638589765625,74.5066528203125L30.423013765625,74.5066528203125L30.423013765625,70.6732788203125L40.207206765625,70.6732788203125L40.207206765625,66.8399658203125L49.566444765625,66.8399658203125L49.566444765625,63.006652820312496L59.350867765625,63.006652820312496L59.350867765625,59.173278820312504L69.135059765625,59.173278820312504L69.135059765625,55.3399658203125L79.010009765625,55.3399658203125L79.010009765625,51.3399658203125L65.135059765625,51.3399658203125L65.135059765625,55.1732788203125L55.350867765625,55.1732788203125L55.350867765625,59.006652820312496L45.566444765625,59.006652820312496L45.566444765625,62.8399658203125L36.207206765625,62.8399658203125L36.207206765625,66.6732788203125L26.423013765625,66.6732788203125L26.423013765625,70.5066528203125L16.638589765625,70.5066528203125L16.638589765625,74.3399658203125Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><g transform="matrix(-1,2.3107929791876813e-8,2.3107929791876813e-8,1,104.27978463609028,-0.0000012048449775647896)"><path d="M62.507812578125,41.394223765625L62.507812578125,59.009647765625L62.508312578125,59.009647765625Q62.508312578125,59.132438765625,62.520348578125,59.254638765625Q62.532383578125,59.376838765625,62.556339578125,59.497268765625Q62.580295578125,59.617702765625,62.615939578125,59.735206765625Q62.651584578125,59.852714765625,62.698573578125,59.966155765625Q62.745565578124996,60.079604765625,62.803449578125,60.187896765625Q62.861333578125,60.296188765625,62.929552578125,60.398288765625Q62.997774578125004,60.500388765625,63.075672578125,60.595306765625Q63.153572578125,60.690227765625,63.240398578124996,60.777053765625Q63.327226578125,60.863883765625,63.422145578125,60.941779765625Q63.517064578125,61.019679765625,63.619163578125,61.087897765625Q63.721261578125,61.156120765625,63.829556578125,61.214004765625Q63.937848578125,61.271888765625,64.051294578125,61.318877765625Q64.164740578125,61.365871765625,64.282245578125,61.401515765625Q64.399750578125,61.437160765625,64.520183578125,61.461112765625Q64.640617578125,61.485069765625,64.762818578125,61.497108765625Q64.885020578125,61.509143765625,65.007812578125,61.509143765625Q65.130605578125,61.509143765625,65.252805578125,61.497108765625Q65.37500757812501,61.485069765625,65.495439578125,61.461112765625Q65.615873578125,61.437160765625,65.733378578125,61.401515765625Q65.850883578125,61.365871765625,65.964327578125,61.318877765625Q66.077773578125,61.271888765625,66.186067578125,61.214004765625Q66.294361578125,61.156120765625,66.39645857812499,61.087897765625Q66.498557578125,61.019679765625,66.593478578125,60.941779765625Q66.688398578125,60.863883765625,66.775224578125,60.777053765625Q66.862052578125,60.690227765625,66.939951578125,60.595306765625Q67.017850578125,60.500385765625,67.086069578125,60.398284765625Q67.154291578125,60.296188765625,67.212174578125,60.187896765625Q67.270058578125,60.079604765625,67.317047578125,59.966155765625Q67.364040578125,59.852714765625,67.399684578125,59.735206765625Q67.43532957812499,59.617702765625,67.459283578125,59.497268765625Q67.483241578125,59.376838765625,67.495277578125,59.254638765625Q67.50731357812501,59.132438765625,67.507312578125,59.009643765625L67.507812578125,59.009647765625L67.507812578125,30.435080565625Q67.507812578125,28.508460065625002,66.484829578125,26.919872265625Q65.529446578125,25.436258065625,63.936626578125,24.632318065625Q62.343807578125,23.828377865625,60.582784678125,23.940947365625Q58.697160278125,24.061482065625,57.147180078125004,25.205785765625L50.655034078125,29.998743065625L50.655330778125,29.999145065625Q50.537706578125,30.085983265625,50.431009078125,30.185942665625Q50.324311478125,30.285902965625,50.229995978125,30.397621165625Q50.135680478124996,30.509338865625,50.055033178125,30.631291365625Q49.974386178125,30.753244365625,49.908507378125,30.883768065625Q49.842628678125,31.014291765625,49.792417078125,31.151605565624997Q49.742205178125,31.288919465625,49.708345178125,31.431151365625Q49.674485178124996,31.573383365625,49.657438978125,31.718593565625Q49.640392778125,31.863802865625,49.640392578125,32.010009765625Q49.640392578125,32.132802965625004,49.652428178125,32.255003965625Q49.664463978125,32.377204865625,49.688419778125,32.497637765625Q49.712375378125,32.618070765625,49.748020178125,32.735576765625Q49.783665178125,32.853080765625,49.830655778125,32.966525765625Q49.877646478125,33.079972765625,49.935530678125,33.188264765625Q49.993414678125,33.296558765625,50.061634578125,33.398656765625Q50.129854178125,33.500755765625,50.207753078125,33.595676765625Q50.285651778125,33.690595765625,50.372479278125,33.777422765625Q50.459306678125,33.864250765625,50.554226678125,33.942149765625004Q50.649146578125,34.020047765625,50.751244878125,34.088267765625Q50.853343178125,34.156488765625,50.961636578125,34.214372765625Q51.069929978125,34.272256765625,51.183375478125,34.319246765624996Q51.296820938125,34.366237765625,51.414326068125,34.401881765625Q51.531831208125,34.437526765625,51.652264388125,34.461481765625Q51.772697478125,34.485439765625,51.894898738125,34.497474765625Q52.017100018125,34.509509765625,52.139892578125,34.509509765625Q52.540665328125,34.509509765625,52.921347378125,34.384210765625Q53.302029478125,34.258910765625004,53.624453878125,34.020874765625L53.624751078125,34.021277765625L60.116897078125,29.228320565625Q60.859572378125,28.680025565625,61.683691978125,29.095981165625Q62.507812578125,29.511938065625,62.507812578125,30.435080565625L62.507812578125,34.447646765625L54.127081178125,42.530595765625Q52.139404199435,44.447652765625,52.139404817455,47.209153765625004L52.139404353945,47.209153765625004L52.139404353945,54.009643765625L52.139904260635,54.009643765625Q52.139904260636,54.132438765625,52.151940035125,54.254638765625Q52.163975809125,54.376838765624996,52.187931444125,54.497268765625Q52.211887084125,54.617702765625,52.247531888125,54.735206765625Q52.283176678125,54.852714765625,52.330167358125,54.966155765625Q52.377158048125,55.079604765625,52.435042058125,55.187896765625Q52.492926088125,55.296188765625,52.561145958125,55.398284765625Q52.629365858125,55.500388765625,52.707264658125,55.595306765625Q52.785163398125,55.690231765625,52.871990858125,55.777053765625Q52.958818378125,55.863883765625,53.053738358125,55.941779765625Q53.148658278125,56.019679765625,53.250756478125,56.087897765625Q53.352854878125,56.156120765625,53.461148278125,56.214004765625Q53.569441578125,56.271888765625,53.682886978125,56.318877765625Q53.796332578125,56.365867765625,53.913837678125,56.401511765625Q54.031342878125,56.437156765625,54.151775878125,56.461112765625Q54.272209178125,56.485069765625,54.394410578125,56.497108765625Q54.516612078125,56.509143765625,54.639404278125,56.509143765625Q54.762196978125,56.509143765625,54.884398478125,56.497108765625Q55.006599378125,56.485069765625,55.127032278125,56.461112765625Q55.247465578125,56.437156765625,55.364970878125,56.401511765625Q55.482475978125,56.365867765625,55.595921278125,56.318877765625Q55.709366778125,56.271888765625,55.817660378125,56.214004765625Q55.925953578125004,56.156120765625,56.028051578125,56.087897765625Q56.130150278125,56.019679765625,56.225069978125,55.941779765625Q56.319990178124996,55.863883765625,56.406817478125,55.777053765625Q56.493645178125,55.690231765625,56.571543678124996,55.595306765625Q56.649442678125,55.500388765625,56.717662378125,55.398284765625Q56.785882478125004,55.296188765625,56.843766678125,55.187896765625Q56.901650478125,55.079604765625,56.948640778125,54.966155765625Q56.995632178125,54.852714765625,57.031276678124996,54.735206765625Q57.066921678125,54.617702765625,57.090877078125,54.497268765625Q57.114832878125,54.376838765624996,57.126869178125,54.254638765625Q57.138904578125,54.132438765625,57.138904578125,54.009643765625L57.139404278125,54.009643765625L57.139404278125,47.209153765625004Q57.139404778125,46.571883765625,57.598101578125,46.129483765625L62.507812578125,41.394223765625Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><ellipse cx="40.639892578125" cy="14.510009765625" rx="5.5" ry="5.5" fill="currentColor" fill-opacity="1"/><path d="M47.010009765625 25.3399658203125C47.010009765625 23.130826820989327 48.80087076630183 21.3399658203125 51.010009765625 21.3399658203125L54.010010719299316 21.3399658203125C56.771434468453286 21.3399658203125 59.010010719299316 23.578542071158534 59.010010719299316 26.3399658203125L59.010010719299316 36.3399658203125C59.010010719299316 39.65367431929726 56.323719218284076 42.3399658203125 53.010010719299316 42.3399658203125L49.010009765625 42.3399658203125C47.90544026596341 42.3399658203125 47.010009765625 41.44453531997409 47.010009765625 40.3399658203125Z" fill="currentColor" fill-opacity="1" transform="matrix(-1,7.526111289735127e-9,7.526111289735127e-9,1,94.02001937064304,-3.538025659111099e-7)"/></g></svg>\n',
  'wheelchair-lift':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-737.31 -105.33)"><g clip-path="url(#master_svgh_79_0990)"><path d="M793.284108134375,177.6700200571289L783.989990234375,177.6700200571289L783.989990234375,181.6700200571289L797.284107234375,181.6700200571289L797.284107234375,175.1700200571289L806.695873234375,175.1700200571289L806.695873234375,168.6700209571289L815.989994234375,168.6700209571289L815.989994234375,164.6700211571289L802.695873234375,164.6700211571289L802.695873234375,171.1700210571289L793.284108134375,171.1700210571289L793.284108134375,177.6700200571289Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><path d="M796.26025390625,168.32999420166016L755.76025390625,168.32999420166016L755.76025390625,164.32999420166016L796.26025390625,164.32999420166016L796.26025390625,168.32999420166016Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><path d="M752.41894531875,162.34000396728516L756.22925231875,166.34000396728516L751.24975585937,166.34000396728516L751.24975588304,170.34000396728516L756.22949651875,170.34000396728516L752.41918941875,174.34000396728516L756.53432031875,174.34000396728516L762.24978071875,168.34000496728515L758.24975681875,168.34000496728515L758.24975681875,168.34000296728516L762.24953671875,168.34000296728516L756.53407621875,162.34000396728516L752.41894531875,162.34000396728516Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1" transform="matrix(-0.9335808753967285,0.35836783051490784,0.35836783051490784,0.9335808753967285,1394.424253482968,-258.44117673843357)"/><path d="M776.56702046875,120.74000406728516C776.56702046875,123.17005776728516,774.57914746875,125.14000416728516,772.12697946875,125.14000416728516C769.67481246875,125.14000416728516,767.68693846875,123.17005776728516,767.68693846875,120.74000406728516C767.68693846875,118.30995056728516,769.67481246875,116.34000396728516,772.12697946875,116.34000396728516C774.57914746875,116.34000396728516,776.56702046875,118.30995056728516,776.56702046875,120.74000406728516ZM767.00005746875,132.78651996728516C766.31247546875,130.24356996728517,767.83530846875,127.62973296728515,770.40139846875,126.94835196728516C772.96748946875,126.26697156728515,775.60511446875,127.77606996728515,776.29269446875,130.31901996728516L777.66833346875,135.40667196728515L784.85210946875,135.40710996728515C786.07794946875,135.40710996728515,787.07168746875,136.39188596728516,787.07168746875,137.60666996728514C787.07168746875,138.82145496728515,786.07794946875,139.80623196728516,784.85210946875,139.80667096728516L778.85803646875,139.80667096728516L779.55203246875,142.37333896728515L783.79712146875,142.37333896728515Q787.70333446875,142.37333896728515,789.02157946875,146.01723096728514L792.82807146875,156.54066096728516C792.92859246875,156.81852696728515,792.97998046875,157.11149196728516,792.97998046875,157.40666996728515C792.97998046875,158.82391696728516,791.82062146875,159.97282396728517,790.39047646875,159.97282396728517C789.29726446875,159.97282396728517,788.32181546875,159.29248096728514,787.95239846875,158.27285396728516L784.14542046875,147.74959896728515Q784.05753746875,147.50667196728517,783.79712146875,147.50667196728517L774.48033146875,147.50615696728516Q774.46309046875,147.50615696728516,774.44585046875,147.50592996728517C772.46143746875,147.53352896728515,770.63515346875,146.23053596728516,770.09803546875,144.24406796728516L767.00005746875,132.78651996728516ZM755.97998046875,146.77333796728516C755.97998046875,140.61576996728516,760.16465666875,135.23042696728515,766.17198746875,133.65703796728516L766.90721146875,136.49854996728516C762.20916226875,137.73917596728515,758.94000766875,141.95519296728514,758.94000766875,146.77333796728516C758.94000766875,152.64596596728515,763.74403616875,157.40666996728515,769.67010546875,157.40666996728515C774.88243146875,157.40666996728515,779.34084146875,153.69463696728516,780.23951746875,148.60666996728514L783.23465546875,148.60666996728514C782.30953046875,155.32861696728514,776.51602146875,160.34000396728516,769.67010546875,160.34000396728516C762.10925866875,160.34000396728516,755.97998046875,154.26600296728515,755.97998046875,146.77333796728516Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/><path d="M797.14916996875,149.2820816040039L800.95947696875,153.2820816040039L795.97998046875,153.2820816040039L795.97998046875,157.2820816040039L800.95947696875,157.2820816040039L797.14916996875,161.2820816040039L801.26430086875,161.2820816040039L806.97976146875,155.2820826040039L802.97998146875,155.2820826040039L802.97998146875,155.2820806040039L806.97976146875,155.2820806040039L801.26430086875,149.2820816040039L797.14916996875,149.2820816040039Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1" transform="matrix(0.9335806965827942,-0.3583680987358093,0.3583680987358093,0.9335806965827942,-0.6294999229753557,295.169044105161)"/></g></g></svg>\n',
  wheelchair:
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-0 -105.33)"><g clip-path="url(#master_svga_85_0796)"><g><path d="M30.442777875,140.28418448836783Q30.075950875,140.38113477819726,29.713408875,140.49304390219726Q29.350865875,140.60495299219727,28.993218875,140.73163277219726Q28.635568875,140.85831249219726,28.283414875,140.99954974219727Q27.931259875000002,141.14078700219727,27.585192875,141.29634430219727Q27.239123875,141.45190160219727,26.899725875,141.62151720219725Q26.560327575000002,141.79113290219726,26.228169475,141.97452190219727Q25.896009475,142.15791060219726,25.571649575000002,142.35476400219727Q25.247289674999998,142.55161760219727,24.931274375,142.76160480219727Q24.615258175,142.97159190219728,24.308117875,143.19435950219727Q24.000977475,143.41712740219725,23.703229874999998,143.65230130219726Q23.405481375,143.88747480219726,23.117625675,144.13465860219728Q22.829770075,144.38184260219725,22.552291875,144.64062120219725Q22.274812675,144.89939930219725,22.008177775,145.16933730219728Q21.741542375,145.43927480219727,21.486199374999998,145.71991820219728Q21.230855975,146.00056080219727,20.987234075,146.29143760219728Q20.743612775,146.58231400219728,20.512122375,146.88293500219726Q20.280631775,147.18355560219726,20.061661675,147.49341540219726Q19.842691875,147.80327460219726,19.636610975,148.12185190219728Q19.430529575,148.44042780219726,19.237683775,148.76718710219725Q19.044837975,149.09394550219727,18.865551975,149.42833710219728Q18.686265675,149.76272770219725,18.520840875,150.10418890219728Q18.355415775,150.44564850219726,18.204130375,150.79360450219727Q18.052844775,151.14155950219725,17.915953175,151.49542650219726Q17.779061575,151.84929250219727,17.656794075,152.20847450219728Q17.534526465,152.56765550219725,17.427088675,152.93154850219727Q17.319650885,153.29544050219727,17.227223575,153.66343450219728Q17.134796145,154.03142450219727,17.057534605,154.40289650219728Q16.980273095,154.77436850219726,16.918307375,155.14869650219725Q16.856341635,155.52302350219728,16.809775915,155.89957650219728Q16.763210207,156.27613050219728,16.73212282,156.65427550219727Q16.701035427,157.03242150219728,16.685478651,157.41152150219727Q16.669921875,157.79062450219726,16.669921875,158.17004750219726Q16.669921875,158.62419750219726,16.692205932,159.07779850219725Q16.714489989,159.53140250219727,16.759004422,159.98336450219728Q16.803518845,160.43532550219726,16.870156405,160.88455950219728Q16.936793955,161.33379150219727,17.025394115,161.77921450219728Q17.113994305,162.22463950219728,17.224343595,162.66517850219725Q17.334692955,163.10571650219725,17.466525555,163.54031150219726Q17.598358155,163.97490550219726,17.751356475,164.40250750219727Q17.904354775,164.83010850219728,18.078150275,165.24968750219728Q18.251945775,165.66926550219728,18.446119775,166.07981350219725Q18.640293575,166.49036050219726,18.854378175,166.89088450219725Q19.068462875,167.29140850219727,19.301942375,167.68094650219726Q19.535421575,168.07048250219725,19.787733575,168.44809350219725Q20.040045475,168.82570450219725,20.310582175,169.19048150219726Q20.581118775,169.55525950219726,20.869228375,169.90632250219727Q21.157337675,170.25738550219728,21.462325575,170.59388750219728Q21.767313975,170.93038950219727,22.088446175,171.25152250219728Q22.409578275,171.57265450219728,22.746081375,171.87764350219726Q23.082583475,172.18263050219727,23.433646175,172.47074150219726Q23.784708475000002,172.75884650219726,24.149484175,173.02938450219727Q24.514260274999998,173.29992250219726,24.891871475000002,173.55223450219728Q25.269483575000002,173.80454650219727,25.659020375,174.03802450219726Q26.048557275,174.27150350219728,26.449081375,174.48559150219728Q26.849605875,174.69967250219727,27.260150875,174.89384450219728Q27.670696875,175.08801650219726,28.090276875,175.26181450219727Q28.509854875000002,175.43561150219728,28.937457875,175.58860750219725Q29.365058875000003,175.74161150219726,29.799653875,175.87344350219726Q30.234246875,176.00527550219726,30.674786875000002,176.11562750219727Q31.115325875,176.22597850219728,31.560748875,176.31457550219727Q32.006171875,176.40317950219728,32.455405875,176.46981450219727Q32.904639875,176.53645350219728,33.356603875000005,176.58096650219727Q33.808566875,176.62548050219726,34.262168875,176.64776250219728Q34.715770875000004,176.67004750219726,35.169921875,176.67004750219726Q35.584869874999995,176.67004750219726,35.999396875,176.65144350219725Q36.413924875,176.63283950219727,36.827201875,176.59566850219727Q37.240478875,176.55849850219727,37.651671875000005,176.50283450219726Q38.062867874999995,176.44717050219725,38.471152875,176.37312350219727Q38.879439875,176.29907650219727,39.283994875000005,176.20679850219727Q39.688550875000004,176.11452150219725,40.088561874999996,176.00419950219725Q40.488570875,175.89387850219725,40.883231875,175.76573150219727Q41.277894875,175.63758450219726,41.666413875,175.49187050219726Q42.054935875,175.34615750219726,42.436530875,175.18317050219727Q42.818126875000004,175.02018350219726,43.192031875,174.84025550219727Q43.565934874999996,174.66032450219726,43.931396875000004,174.46380950219725Q44.296855875,174.26729250219728,44.653138874999996,174.05458850219725Q45.009421875,173.84188450219727,45.355807874999996,173.61342250219727Q45.702193875,173.38496050219726,46.037990875,173.14119350219727Q46.373786875,172.89742650219728,46.698314875,172.63885150219727Q47.022840875,172.38027550219726,47.335446875,172.10741050219727Q47.648055875,171.83454550219727,47.948115875,171.54793550219728Q48.248176875,171.26132950219727,48.535083875,170.96155550219726Q48.821990875,170.66178150219727,49.095168875,170.34944550219726Q49.368342875,170.03710950219727,49.627242875,169.71283750219726Q49.886138875,169.38856650219725,50.130241875,169.05301450219727Q50.374339875,168.71746050219727,50.603149875,168.37130150219727Q50.831958875,168.02514250219727,51.045013875,167.66907150219726Q51.258071875,167.31300150219727,51.454948875,166.94773450219725Q51.651828875,166.58246950219726,51.832133875,166.20874550219727Q52.012435875,165.83502150219726,52.175803875,165.45358850219728Q52.339171875,165.07215450219726,52.485271875,164.68378050219727Q52.631370875,164.29540650219727,52.759910875,163.90087350219727Q52.888450875,163.50634050219728,52.999175875,163.10643950219728Q53.109893875,162.70653750219725,53.202575875,162.30207450219726Q53.295253875,161.89760950219727,53.369704875,161.48939850219728Q53.444152875,161.08118850219728,53.500224875,160.67004750219726L49.452777875,160.67004750219726Q49.398177875,160.98197950219728,49.330012875,161.29123150219726Q49.261848875,161.60048250219728,49.180244875,161.90646350219725Q49.098640875,162.21244450219726,49.003760875,162.51457250219727Q48.908874875,162.81669850219726,48.800895875,163.11439550219725Q48.692908875,163.41209050219726,48.572036874999995,163.70478850219726Q48.451158875000004,163.99748650219726,48.317618875,164.28462750219728Q48.184077875,164.57176950219727,48.038127875,164.85280650219727Q47.892179875,165.13384250219727,47.734099875,165.40824150219726Q47.576018875,165.68263850219728,47.406110874999996,165.94987250219725Q47.236201875,166.21710550219726,47.054790874999995,166.47666950219727Q46.873374874999996,166.73623250219725,46.680802875,166.98762550219726Q46.488229875,167.23901950219727,46.284864875,167.48176550219728Q46.081498875,167.72451250219726,45.867730875,167.95814850219728Q45.653960874999996,168.19178750219726,45.430196875,168.41586850219727Q45.206430874999995,168.63994950219725,44.973094875,168.85404550219727Q44.739760875,169.06814550219727,44.497302875,169.27185250219728Q44.254842875,169.47555950219726,44.003720875,169.66848550219726Q43.752597875,169.86141250219725,43.493291875,170.04319150219726Q43.233985875,170.22497150219726,42.966991875000005,170.39525650219727Q42.699996875,170.56554050219728,42.425820875,170.72400650219726Q42.151647874999995,170.88247250219726,41.870816875,171.02881850219725Q41.589984875,171.17516350219728,41.303031875,171.30911050219726Q41.016078875000005,171.44305450219727,40.723554875000005,171.56434250219726Q40.431026875,171.68563250219728,40.133483874999996,171.79403650219726Q39.835939875,171.90243750219727,39.533946875,171.99774550219726Q39.231954875,172.09305550219727,38.926089875,172.17508850219727Q38.620223875,172.25712250219726,38.311067875,172.32572550219726Q38.001910875,172.39432550219726,37.690057875,172.44936350219726Q37.378200875000005,172.50440550219727,37.064239875,172.54577650219727Q36.750278875,172.58714650219727,36.434812875,172.61477250219727Q36.119342875,172.64239550219727,35.802970875,172.65621950219727Q35.486594875,172.67004750219726,35.169921875,172.67004750219726Q34.813966875,172.67004750219726,34.458440875,172.65258450219727Q34.102912875,172.63511650219726,33.748672875,172.60022750219727Q33.394431874999995,172.56533850219728,33.042329875,172.51310750219727Q32.690227875000005,172.46088050219726,32.341109875,172.39143350219726Q31.991994875,172.32199050219725,31.646707875,172.23550050219725Q31.301419875,172.14901150219725,30.960792875,172.04568450219728Q30.620164875,171.94235650219727,30.285016875,171.82243550219727Q29.949868875,171.70251850219728,29.621009875,171.56629950219727Q29.292150875,171.43008050219726,28.970370875,171.27789150219726Q28.648591875,171.12570150219727,28.334666875,170.95790450219727Q28.020742875,170.79010750219726,27.715429874999998,170.60711050219726Q27.410117874999997,170.42411450219726,27.114151874999997,170.22635450219727Q26.818185874999998,170.02859450219728,26.532280874999998,169.81655350219728Q26.246376075,169.60451150219725,25.971219975,169.37869850219727Q25.696062075,169.15288150219726,25.432317775,168.91383750219725Q25.168571475,168.67479350219728,24.916872975,168.42309350219728Q24.665174475,168.17139450219727,24.426130275,167.90764950219727Q24.187085175,167.64390550219727,23.961269875,167.36874950219726Q23.735454575,167.09359150219726,23.523412275,166.80768550219727Q23.311369875,166.52177850219726,23.113612175,166.22581250219727Q22.915854475,165.92984750219728,22.732856775000002,165.62453450219726Q22.549859474999998,165.31922150219725,22.382063375,165.00530050219726Q22.214267775,164.69137550219727,22.062077475,164.36959450219726Q21.909886375,164.04781550219727,21.773668275,163.71895550219728Q21.637450174999998,163.39009450219726,21.517532375000002,163.05494850219728Q21.397614975,162.71980050219727,21.294286775,162.37917350219726Q21.190957975,162.03854750219728,21.104468375,161.69326050219726Q21.017978175,161.34797250219725,20.948534975,160.99885550219727Q20.879091275,160.64974250219726,20.826861875,160.29763950219726Q20.774632475,159.94553750219725,20.739743275000002,159.59129750219728Q20.704853575,159.23705650219728,20.687387475,158.88152850219726Q20.669921875,158.52600250219726,20.669921875,158.17004750219726Q20.669921675,157.87312550219727,20.682076975,157.57645250219727Q20.694232475,157.27977750219728,20.718523075,156.98385250219727Q20.742813075,156.68792350219726,20.779197675,156.39323850219728Q20.815582275,156.09855250219726,20.864000275000002,155.80560450219727Q20.912417375,155.51265550219728,20.972787375,155.22193350219726Q21.033157375000002,154.93121350219727,21.105378175,154.64320850219727Q21.177598475,154.35520150219727,21.261548975,154.07039450219727Q21.345499075,153.78558750219727,21.441038575,153.50445550219726Q21.536577675,153.22332250219728,21.643546075,152.94633750219725Q21.750514074999998,152.66935150219726,21.868731975,152.39697850219727Q21.986949475,152.12460350219726,22.116218075,151.85729650219727Q22.245487175,151.58999050219725,22.385591075,151.32820150219726Q22.525694375,151.06641050219727,22.676397275,150.81057550219725Q22.827100275,150.55473950219726,22.988150575,150.30528850219727Q23.149200475,150.05583760219727,23.320327275,149.81318760219727Q23.491454075,149.57053850219728,23.672371875,149.33509830219725Q23.853288675,149.09965710219726,24.043692575,148.87182040219727Q24.234096575,148.64398380219725,24.433668175,148.42413330219728Q24.633238775,148.20428230219727,24.841642375,147.99278590219726Q25.050046875,147.78128910219726,25.266935375,147.57850220219726Q25.483822775,147.37571430219725,25.708830875,147.18197490219725Q25.933837875000002,146.98823590219726,26.166588775,146.80387120219726Q26.399337775,146.61950540219726,26.639440575000002,146.44482330219728Q26.879542875,146.27014060219727,27.126595875,146.10543440219726Q27.373646875,145.94072720219725,27.627235875,145.78627300219728Q27.880822875,145.63181780219728,28.140521874999997,145.48787450219726Q28.400219874999998,145.34393020219727,28.665592875,145.21073820219726Q28.930966875,145.07754610219726,29.201570875,144.95532990219726Q29.472172875,144.83311320219727,29.747551875,144.72207690219727Q30.022931874999998,144.61104110219728,30.302627875,144.51137160219727Q30.582320875,144.41170170219726,30.865861875,144.32356550219725Q31.149402875,144.23542930219728,31.436313875,144.15897460219728L30.442777875,140.28418448836783Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><g><path d="M38.48991395292969,128.6700210571289Q38.637206052929685,128.6700210571289,38.78432035292969,128.6627930571289Q38.93143465292969,128.6555660571289,39.07801725292969,128.6411290571289Q39.224599852929686,128.6266920571289,39.370296452929686,128.6050800571289Q39.515994052929685,128.5834670571289,39.660455752929686,128.55473105712892Q39.804917352929685,128.5259960571289,39.947794952929684,128.4902080571289Q40.090673452929686,128.45441805712892,40.23162265292969,128.41166305712892Q40.37257195292969,128.3689060571289,40.511253352929685,128.3192840571289Q40.64993475292969,128.2696630571289,40.786014552929686,128.2132970571289Q40.92209435292969,128.1569310571289,41.055244452929685,128.0939560571289Q41.18839455292969,128.0309810571289,41.318294552929686,127.96154805712891Q41.44819475292969,127.8921150571289,41.574529752929685,127.81639105712891Q41.700866752929684,127.7406680571289,41.82333475292969,127.6588370571289Q41.94580275292969,127.57700605712891,42.06410975292969,127.4892650571289Q42.18241475292969,127.40152405712891,42.296273752929686,127.30808305712891Q42.410131752929686,127.21464305712891,42.51926675292969,127.1157280571289Q42.62840275292969,127.0168130571289,42.73255475292969,126.9126610571289Q42.83670575292969,126.80851105712891,42.93562175292969,126.6993750571289Q43.03453675292969,126.59023955712891,43.12797775292969,126.4763822571289Q43.22141875292969,126.36252405712891,43.30915975292969,126.2442178571289Q43.396899752929684,126.1259117571289,43.478730752929685,126.00344275712891Q43.56056175292969,125.88097385712891,43.63628575292969,125.7546377571289Q43.712007752929686,125.6283016571289,43.78144075292969,125.49840255712891Q43.85087375292969,125.3685016571289,43.91384875292969,125.23535155712891Q43.97682375292969,125.1022014571289,44.03318975292969,124.96612165712891Q44.089555752929684,124.8300418571289,44.13917775292968,124.69136045712891Q44.188798752929685,124.5526785571289,44.23155575292969,124.4117298571289Q44.27431175292969,124.2707800571289,44.310100752929685,124.1279020571289Q44.345889752929686,123.9850244571289,44.37462475292969,123.8405628571289Q44.403360752929686,123.69610115712891,44.42497275292969,123.5504040571289Q44.446585752929685,123.40470695712891,44.46102375292969,123.2581243571289Q44.47545975292969,123.1115417571289,44.48268675292969,122.96442695712891Q44.48991375292969,122.8173127571289,44.48991375292969,122.6700210571289Q44.48991375292969,122.5227289571289,44.48268575292968,122.37561415712891Q44.47545975292969,122.22850035712891,44.461022752929686,122.0819177571289Q44.44658475292969,121.9353351571289,44.42497275292969,121.78963755712891Q44.403360752929686,121.64393995712891,44.374623752929686,121.49947835712891Q44.345887752929684,121.35501675712891,44.310100752929685,121.2121391571289Q44.274310752929686,121.06926205712891,44.23155475292969,120.92831275712891Q44.18879775292969,120.7873630571289,44.13917775292968,120.6486816571289Q44.089555752929684,120.50999995712891,44.03318975292969,120.37392015712891Q43.97682375292969,120.23784065712891,43.91384875292969,120.1046903571289Q43.85087375292969,119.97154025712891,43.78144075292969,119.8416404571289Q43.712007752929686,119.71174075712891,43.63628475292969,119.58540435712891Q43.56056175292969,119.4590680571289,43.478730752929685,119.3365993571289Q43.396899752929684,119.21413085712891,43.30915875292969,119.09582495712891Q43.22141775292969,118.9775190571289,43.12797675292968,118.86366125712891Q43.03453475292969,118.7498030571289,42.93561975292969,118.6406671571289Q42.83670475292969,118.53153135712891,42.73255375292969,118.42738035712891Q42.62840275292969,118.32322935712891,42.519265752929684,118.2243143571289Q42.41012975292969,118.1253992571289,42.29627275292969,118.0319583571289Q42.182412752929686,117.9385173571289,42.06410775292969,117.85077585712891Q41.94580175292969,117.7630340571289,41.823333752929685,117.6812032571289Q41.70086475292969,117.59937238712891,41.57452875292969,117.52364927712891Q41.448192752929685,117.44792628712891,41.318292652929685,117.3784934271289Q41.188392652929686,117.3090605771289,41.05524345292969,117.2460852871289Q40.922093352929686,117.1831099371289,40.78601365292969,117.1267438271289Q40.64993475292969,117.07037770712891,40.51125245292969,117.0207566571289Q40.372570952929685,116.9711355571289,40.231621752929684,116.92837902712891Q40.09067155292969,116.8856224971289,39.947793952929686,116.8498335171289Q39.80491635292969,116.8140445471289,39.660455752929686,116.78530935712891Q39.515994052929685,116.75657416912891,39.370296452929686,116.73496199412891Q39.22459935292969,116.71334980812891,39.078016752929685,116.69891269512891Q38.93143465292969,116.68447558112891,38.784319852929684,116.6772483191289Q38.637206052929685,116.6700210571289,38.48991395292969,116.6700210571289Q38.34262225292969,116.6700210571289,38.19550805292969,116.6772483191289Q38.048393752929684,116.68447558112891,37.901811552929686,116.69891269512891Q37.755228952929684,116.71334980812891,37.60953095292969,116.73496198612891Q37.46383335292969,116.75657416912891,37.31937165292969,116.78530935712891Q37.17490955292969,116.8140445471289,37.03203205292969,116.8498335171289Q36.88915495292969,116.8856224971289,36.74820615292969,116.92837902712891Q36.60725595292969,116.9711355571289,36.46857455292969,117.0207566271289Q36.329892652929686,117.07037770712891,36.19381285292969,117.1267438271289Q36.05773355292969,117.1831099371289,35.92458345292969,117.2460852871289Q35.79143335292969,117.30906063712891,35.66153335292969,117.3784934871289Q35.53163335292969,117.44792634712891,35.40529675292969,117.52364945712891Q35.278960752929684,117.5993725071289,35.156491952929684,117.68120335712891Q35.03402355292969,117.7630343571289,34.91571785292969,117.85077585712891Q34.79741215292969,117.93851745712891,34.68355415292969,118.0319583571289Q34.569695952929685,118.1253992571289,34.46055985292969,118.22431425712891Q34.351423952929686,118.32322935712891,34.247272952929684,118.42738035712891Q34.14312195292969,118.53153135712891,34.04420665292969,118.6406671571289Q33.94529175292969,118.7498030571289,33.85185095292969,118.86366125712891Q33.75840995292969,118.9775190571289,33.67066835292969,119.09582495712891Q33.58292675292969,119.21413085712891,33.501095752929686,119.3365993571289Q33.419264752929685,119.4590680571289,33.34354185292969,119.58540435712891Q33.26781895292969,119.71174095712891,33.198386152929686,119.8416409571289Q33.12895325292969,119.97154045712891,33.065977952929686,120.1046905571289Q33.00300265292969,120.23784065712891,32.94663655292969,120.37392015712891Q32.890270452929684,120.50999995712891,32.840649652929685,120.6486816571289Q32.79102845292969,120.7873630571289,32.748271952929684,120.92831275712891Q32.70551535292969,121.06926205712891,32.669726352929686,121.2121395571289Q32.633937352929685,121.35501715712891,32.605202152929685,121.4994788571289Q32.57646705292969,121.64393995712891,32.55485485292969,121.78963755712891Q32.53324265292969,121.9353351571289,32.51880575292969,122.0819177571289Q32.50436855292969,122.22850035712891,32.49714125292969,122.37561415712891Q32.48991395292969,122.5227289571289,32.48991395292969,122.6700210571289Q32.48991395292969,122.8173127571289,32.49714125292969,122.9644274571289Q32.50436855292969,123.1115417571289,32.518805652929686,123.2581243571289Q32.53324265292969,123.40470695712891,32.55485485292969,123.5504035571289Q32.57646705292969,123.69610115712891,32.605202152929685,123.8405628571289Q32.633937352929685,123.9850244571289,32.669726352929686,124.1279025571289Q32.70551535292969,124.27077965712891,32.748271952929684,124.4117293571289Q32.791028352929686,124.55267815712891,32.84064945292969,124.6913595571289Q32.890270452929684,124.8300409571289,32.94663645292969,124.9661207571289Q33.00300265292969,125.10220055712891,33.065977952929686,125.23535155712891Q33.12895325292969,125.3685016571289,33.198386152929686,125.49840165712891Q33.26781895292969,125.6283016571289,33.343542052929685,125.7546377571289Q33.41926505292969,125.88097385712891,33.50109605292969,126.0034418571289Q33.58292675292969,126.1259107571289,33.67066855292969,126.2442159571289Q33.75840995292969,126.36252215712891,33.85185095292969,126.4763803571289Q33.94529175292969,126.59023765712891,34.04420685292969,126.69937305712891Q34.14312195292969,126.8085100571289,34.247272952929684,126.9126610571289Q34.351423952929686,127.0168110571289,34.46055985292969,127.11572705712891Q34.569695952929685,127.21464205712891,34.683553952929685,127.30808305712891Q34.797411952929686,127.40152405712891,34.915717552929685,127.4892640571289Q35.034023752929684,127.57700605712891,35.15649225292969,127.6588370571289Q35.27896095292969,127.7406680571289,35.405297252929685,127.81639205712891Q35.53163385292969,127.8921150571289,35.661533852929686,127.96154805712891Q35.79143335292969,128.0309810571289,35.92458345292969,128.0939560571289Q36.05773355292969,128.1569310571289,36.19381335292969,128.2132970571289Q36.329893152929685,128.2696630571289,36.46857455292969,128.3192840571289Q36.60725645292969,128.3689060571289,36.74820615292969,128.41166305712892Q36.88915535292969,128.45441805712892,37.032032452929684,128.4902080571289Q37.17491005292969,128.5259960571289,37.31937165292969,128.55473105712892Q37.46383335292969,128.5834670571289,37.60953095292969,128.6050790571289Q37.75522855292969,128.6266920571289,37.90181115292969,128.6411290571289Q38.048393252929685,128.6555660571289,38.19550805292969,128.6627940571289Q38.34262225292969,128.6700210571289,38.48991395292969,128.6700210571289ZM36.15806965292969,131.1359500571289C32.69041085292969,132.0651060571289,30.632548272929686,135.6294290571289,31.561704632929686,139.0970880571289L35.74812415292969,154.7210160571289C36.47395085292969,157.4298360571289,38.94187875292969,159.20664605712892,41.62349475292969,159.1690100571289Q41.64679175292969,159.16931905712892,41.670089752929684,159.16931905712892L41.670089752929684,159.1700210571289L54.26023275292969,159.1700210571289Q54.61214075292969,159.1700210571289,54.73089975292969,159.5012850571289L59.87541775292969,173.8511810571289L59.87607575292969,173.8509440571289Q59.92136575292969,173.9772680571289,59.976194752929686,174.09975005712892Q60.03102275292969,174.2222330571289,60.09506775292969,174.3401530571289Q60.15911675292969,174.4580800571289,60.23200575292969,174.57075105712892Q60.30489775292969,174.6834220571289,60.386199752929684,174.79017605712892Q60.467509752929686,174.8969340571289,60.55675275292968,174.9971540571289Q60.645995752929686,175.0973740571289,60.74265075292969,175.1904640571289Q60.83930975292969,175.2835540571289,60.94280975292969,175.3689690571289Q61.04631275292969,175.4543840571289,61.15604975292969,175.5316160571289Q61.26578875292969,175.6088560571289,61.381122752929684,175.6774600571289Q61.496452752929684,175.7460670571289,61.616698752929686,175.80563305712892Q61.73694775292969,175.8652080571289,61.86140475292969,175.9153940571289Q61.98586075292969,175.9655760571289,62.11379275292968,176.0060810571289Q62.241729752929686,176.04659305712892,62.372392752929684,176.0771870571289Q62.50305575292968,176.1077800571289,62.63567375292969,176.1282690571289Q62.76829575292969,176.1487660571289,62.90209575292968,176.1590460571289Q63.03589675292969,176.16931905712892,63.170089752929684,176.16931905712892Q63.34200275292969,176.16931905712892,63.513084752929686,176.1524660571289Q63.68416575292969,176.1356160571289,63.85276775292969,176.1020740571289Q64.02137775292968,176.0685390571289,64.18588275292969,176.0186390571289Q64.35038775292969,175.9687310571289,64.50920875292968,175.9029390571289Q64.66803775292968,175.8371580571289,64.81964475292969,175.7561190571289Q64.97125675292969,175.67508305712892,65.11419275292968,175.57957505712892Q65.25713375292969,175.48407005712892,65.3900227529297,175.3750150571289Q65.52291075292969,175.2659570571289,65.64446675292969,175.14439405712892Q65.76602975292968,175.02283905712892,65.8750837529297,174.8899540571289Q65.98414575292969,174.7570650571289,66.0796507529297,174.6141200571289Q66.17515975292969,174.4711880571289,66.25619475292969,174.3195760571289Q66.33723475292969,174.16796905712891,66.40301475292969,174.0091400571289Q66.46880375292969,173.8503190571289,66.51870775292969,173.6858100571289Q66.56861075292969,173.5213010571289,66.60214575292969,173.3526950571289Q66.6356887529297,173.1840900571289,66.65253875292969,173.0130080571289Q66.66938775292968,172.8419300571289,66.66938775292968,172.6700210571289Q66.66938775292968,172.0617140571289,66.46410375292969,171.4890980571289L66.4647597529297,171.4888610571289L61.320243752929684,157.1389660571289Q59.53884875292969,152.1700210571289,54.26023275292969,152.1700210571289L48.523677752929686,152.1700210571289L47.58585575292969,148.6700210571289L55.68587875292969,148.6700210571289L55.68587875292969,148.6694220571289Q55.83323075292969,148.6694220571289,55.97987175292968,148.6549800571289Q56.126512752929685,148.6405330571289,56.27103075292969,148.6117860571289Q56.41554975292969,148.58304205712892,56.55655675292969,148.5402680571289Q56.697562752929684,148.4974940571289,56.83369675292968,148.4411030571289Q56.96983375292969,148.3847160571289,57.099784752929686,148.3152540571289Q57.22973675292969,148.2457940571289,57.35225475292969,148.16392705712892Q57.47477375292969,148.0820660571289,57.588676752929686,147.9885880571289Q57.702583752929684,147.8951110571289,57.806773752929686,147.7909160571289Q57.91096875292969,147.6867260571289,58.00444575292968,147.57282105712892Q58.09792375292969,147.4589160571289,58.17978675292969,147.33639705712892Q58.26165175292969,147.2138790571289,58.33111175292969,147.0839270571289Q58.40057375292969,146.9539760571289,58.45696075292969,146.8178410571289Q58.51335175292969,146.6817050571289,58.55612575292969,146.5406990571289Q58.59889975292968,146.3996920571289,58.62764775292969,146.2551730571289Q58.656394752929685,146.1106550571289,58.67083975292969,145.9640140571289Q58.68528175292968,145.81737305712892,58.68527975292969,145.6700210571289Q58.68528175292968,145.52267105712892,58.670837752929685,145.3760280571289Q58.656394752929685,145.2293850571289,58.62764575292969,145.08486605712892Q58.59889975292968,144.94034605712892,58.55612775292968,144.79933905712892Q58.51335375292969,144.6583330571289,58.456962752929684,144.52219805712892Q58.40057375292969,144.38606405712892,58.33111375292969,144.2561130571289Q58.26165175292969,144.1261600571289,58.17978675292969,144.0036390571289Q58.09792375292969,143.88112305712892,58.00444375292969,143.7672190571289Q57.91096875292969,143.6533160571289,57.806773752929686,143.5491220571289Q57.702583752929684,143.4449310571289,57.58867875292969,143.3514540571289Q57.47477375292969,143.2579730571289,57.35225275292969,143.17610705712892Q57.22973675292969,143.0942460571289,57.099784752929686,143.0247840571289Q56.96983375292969,142.9553220571289,56.83369675292968,142.89893305712891Q56.697562752929684,142.8425460571289,56.55655675292969,142.7997740571289Q56.41554975292969,142.7570000571289,56.27103075292969,142.7282520571289Q56.126512752929685,142.6995070571289,55.97987175292968,142.6850640571289Q55.83323075292969,142.6706220571289,55.68587875292969,142.6706200571289L55.68587875292969,142.6700210571289L45.978159752929685,142.6700210571289L44.11920775292969,135.73231505712891C43.190050752929686,132.26465605712892,39.62572865292969,130.20679405712892,36.15806965292969,131.1359500571289Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g><path d="M44.51994287792969,122.6299819946289C44.51994287792969,125.9436912946289,41.83365287792969,128.6299819946289,38.51994287792969,128.6299819946289C35.20623387792969,128.6299819946289,32.51994287792969,125.9436912946289,32.51994287792969,122.6299819946289C32.51994287792969,119.3162726946289,35.20623387792969,116.6299819946289,38.51994287792969,116.6299819946289C41.83365287792969,116.6299819946289,44.51994287792969,119.3162726946289,44.51994287792969,122.6299819946289ZM31.591733877929688,139.0570489946289C30.662577877929685,135.5893899946289,32.72043987792969,132.0250659946289,36.18809887792969,131.0959109946289C39.65575787792969,130.16675599462891,43.22008087792969,132.22461699462892,44.14923687792969,135.69227599462891L46.00818987792969,142.6299819946289L55.71590787792969,142.6305809946289C57.37243287792969,142.6305809946289,58.71530887792969,143.97345699462892,58.71530887792969,145.6299819946289C58.71530887792969,147.2865069946289,57.37243287792969,148.6293829946289,55.71590787792969,148.6299819946289L47.61588287792969,148.6299819946289L48.553706877929685,152.1299819946289L54.290259877929685,152.1299819946289Q59.56887787792969,152.1299819946289,61.35027287792969,157.0989269946289L66.49413287792969,171.4490589946289C66.62997087792968,171.8279649946289,66.69941687792968,172.22746299462892,66.69941687792968,172.6299819946289C66.69941687792968,174.56259199462892,65.13272887792968,176.12927999462892,63.20011887792969,176.12927999462892C61.72281687792969,176.12927999462892,60.404655877929684,175.2015379946289,59.905448877929686,173.8111419946289L54.760928877929686,159.4612459946289Q54.64216987792969,159.1299819946289,54.290259877929685,159.1299819946289L41.70011887792968,159.12927999462892Q41.67682287792969,159.12927999462892,41.653524877929684,159.1289709946289C38.97190887792969,159.16660699462892,36.50398087792969,157.3897969946289,35.778152877929685,154.6809769946289L31.591733877929688,139.0570489946289ZM16.699874877929688,158.1299819946289C16.699874877929688,149.7332989946289,22.35479067792969,142.38964799462892,30.47273087792969,140.2441179946289L31.466266877929687,144.1189079946289C25.117610977929687,145.8106689946289,20.699874877929688,151.5597839946289,20.699874877929688,158.1299819946289C20.699874877929688,166.1381109946289,27.191745877929687,172.6299819946289,35.19987487792969,172.6299819946289C42.243491877929685,172.6299819946289,48.268313877929685,167.5681189946289,49.48273087792969,160.6299819946289L53.53017787792969,160.6299819946289C52.280021877929684,169.7962719946289,44.45102687792969,176.6299819946289,35.19987487792969,176.6299819946289C24.982606877929687,176.6299819946289,16.699874877929688,168.3472519946289,16.699874877929688,158.1299819946289Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g></g></svg>\n',
  'womens-restroom':
    '<svg viewBox="0 0 85.33 85.33" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="master_svg0_78_1563"><rect x="0" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svg1_79_1151"><rect x="101.83000183105469" y="-3.5" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svg2_78_1937"><rect x="206.66000366210938" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg3_78_1973"><rect x="311.989990234375" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg4_79_0744"><rect x="418.32000732421875" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg5_78_2028"><rect x="523.6500244140625" y="-3" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svg6_79_1021"><rect x="627.9800415039062" y="-4" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svg7_79_1021"><rect x="631.9800415039062" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><mask id="master_svg8_79_1028" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="666.6499633789062" y="2" width="50" height="50"><path d="M666.6499633789062,13.904762L704.7452013789062,52L716.6499633789062,25.809525L711.8880573789063,2L680.9356773789062,4.3809524L666.6499633789062,13.904762Z" fill="currentColor" fill-opacity="1"/></mask><clipPath id="master_svg9_78_1954"><rect x="737.31005859375" y="0" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svga_85_0796"><rect x="-3.5" y="101.82999420166016" width="92.33000183105469" height="92.32999420166016" rx="13.5"/></clipPath><clipPath id="master_svgb_79_0768"><rect x="102.33000183105469" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgc_85_0929"><rect x="207.6599884033203" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgd_85_0969"><rect x="312.989990234375" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svge_85_1085"><rect x="418.32000732421875" y="102.32999420166016" width="91.33000183105469" height="91.32999420166016" rx="13"/></clipPath><clipPath id="master_svgf_85_1048"><rect x="526.6500244140625" y="105.32999420166016" width="85.33000183105469" height="85.32999420166016" rx="10"/></clipPath><clipPath id="master_svgg_79_0949"><rect x="627.9800415039062" y="101.32999420166016" width="93.33000183105469" height="93.32999420166016" rx="14"/></clipPath><clipPath id="master_svgh_79_0990"><rect x="735.31005859375" y="103.32999420166016" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgi_85_1121"><rect x="-2" y="208.6599884033203" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgj_79_0893"><rect x="103.33001708984375" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgk_81_0795"><rect x="208.6600341796875" y="208.66000366210938" width="89.33000183105469" height="89.32999420166016" rx="12"/></clipPath><clipPath id="master_svgl_79_0824"><rect x="313.49005126953125" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgm_87_0838"><rect x="418.820068359375" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath><clipPath id="master_svgn_87_0873"><rect x="524.1500854492188" y="208.16000366210938" width="90.33000183105469" height="90.32999420166016" rx="12.5"/></clipPath></defs><g transform="translate(-210.66 -105.33)"><g clip-path="url(#master_svgc_85_0929)"><g><path d="M259.5095980595703,122.67005157470703Q259.5095980595703,122.81734327470703,259.5023690595703,122.96445797470703Q259.4951440595703,123.11157227470703,259.4807070595703,123.25815487470703Q259.4662680595703,123.40473747470703,259.4446560595703,123.55043407470703Q259.4230420595703,123.69613167470703,259.39430805957033,123.84059337470703Q259.3655720595703,123.98505497470703,259.32978205957033,124.12793307470703Q259.2939950595703,124.27081017470704,259.2512380595703,124.41175987470703Q259.2084810595703,124.55270867470703,259.1588590595703,124.69139007470703Q259.1092380595703,124.83007147470703,259.0528720595703,124.96615127470703Q258.9965060595703,125.10223107470703,258.93352905957033,125.23538207470703Q258.87055605957033,125.36853217470703,258.8011250595703,125.49843217470703Q258.7316910595703,125.62833217470703,258.65596805957034,125.75466827470703Q258.5802440595703,125.88100437470703,258.49841305957034,126.00347237470703Q258.4165820595703,126.12594127470703,258.3288420595703,126.24424647470703Q258.24110005957033,126.36255267470703,258.1476590595703,126.47641087470703Q258.0542180595703,126.59026817470703,257.95530105957033,126.69940357470703Q257.8563860595703,126.80854057470702,257.7522350595703,126.91269157470703Q257.6480830595703,127.01684157470703,257.5389480595703,127.11575757470703Q257.42981305957034,127.21467257470704,257.31595605957034,127.30811357470704Q257.2020950595703,127.40155457470703,257.08379005957033,127.48929457470703Q256.9654850595703,127.57703657470704,256.8430160595703,127.65886757470703Q256.7205470595703,127.74069857470703,256.59421205957034,127.81642257470703Q256.4678740595703,127.89214557470703,256.33797605957034,127.96157857470703Q256.2080750595703,128.03101157470704,256.0749240595703,128.09398657470703Q255.94177205957033,128.15696157470703,255.80569505957033,128.21332757470702Q255.6696130595703,128.26969357470702,255.53093305957032,128.31931457470702Q255.39225205957032,128.36893657470702,255.2513050595703,128.41169357470704Q255.11035305957031,128.45444857470704,254.96747605957032,128.49023857470704Q254.82459805957032,128.52602657470703,254.6801380595703,128.55476157470704Q254.5356750595703,128.58349757470702,254.38997805957032,128.60510957470703Q254.2442820595703,128.62672257470703,254.09769805957032,128.64115957470702Q253.95111805957032,128.65559657470703,253.8040030595703,128.66282457470703Q253.6568910595703,128.67005157470703,253.50959805957032,128.67005157470703Q253.3623050595703,128.67005157470703,253.21519105957032,128.66282357470703Q253.06807705957033,128.65559657470703,252.9214950595703,128.64115957470702Q252.7749120595703,128.62672257470703,252.6292140595703,128.60511057470703Q252.48351705957032,128.58349757470702,252.3390550595703,128.55476157470704Q252.1945930595703,128.52602657470703,252.0517170595703,128.49023857470704Q251.9088390595703,128.45444857470704,251.7678900595703,128.41169357470704Q251.6269400595703,128.36893657470702,251.4882580595703,128.31931457470702Q251.34957605957032,128.26969357470702,251.2134960595703,128.21332757470702Q251.0774160595703,128.15696157470703,250.9442650595703,128.09398657470703Q250.8111160595703,128.03101157470704,250.68121705957032,127.96157857470703Q250.55131705957032,127.89214557470703,250.42498005957032,127.81642157470704Q250.2986440595703,127.74069857470703,250.1761760595703,127.65886757470703Q250.0537070595703,127.57703657470704,249.93540205957032,127.48929557470703Q249.8170960595703,127.40155457470703,249.7032380595703,127.30811357470704Q249.58938005957032,127.21467357470704,249.4802440595703,127.11575857470703Q249.3711070595703,127.01684357470702,249.2669560595703,126.91269157470703Q249.1628050595703,126.80854157470704,249.06389005957033,126.69940557470703Q248.96497505957032,126.59027007470704,248.8715350595703,126.47641277470703Q248.77809305957032,126.36255457470703,248.6903500595703,126.24424837470703Q248.6026100595703,126.12594227470703,248.52077905957032,126.00347327470703Q248.43894805957032,125.88100437470703,248.3632250595703,125.75466827470703Q248.2875020595703,125.62833217470703,248.21807005957032,125.49843307470704Q248.14863705957032,125.36853217470703,248.08566205957032,125.23538207470703Q248.0226860595703,125.10223197470702,247.9663200595703,124.96615217470703Q247.9099540595703,124.83007237470703,247.8603320595703,124.69139097470703Q247.8107130595703,124.55270907470702,247.7679560595703,124.41176037470703Q247.72519905957031,124.27081057470703,247.68941005957032,124.12793257470703Q247.6536210595703,123.98505497470703,247.62488505957032,123.84059337470703Q247.5961490595703,123.69613167470703,247.5745380595703,123.55043457470703Q247.55292705957032,123.40473747470703,247.5384900595703,123.25815487470703Q247.52405405957032,123.11157227470703,247.51682505957032,122.96445747470703Q247.50959805957032,122.81734327470703,247.50959805957032,122.67005157470703Q247.50959805957032,122.52275947470703,247.51682605957032,122.37564467470703Q247.52405405957032,122.22853087470703,247.5384900595703,122.08194827470703Q247.55292705957032,121.93536567470703,247.5745380595703,121.78966807470704Q247.5961490595703,121.64397047470703,247.62488505957032,121.49950887470703Q247.6536210595703,121.35504727470703,247.68940905957032,121.21216967470703Q247.72519905957031,121.06929257470703,247.7679560595703,120.92834327470703Q247.8107130595703,120.78739357470702,247.8603330595703,120.64871217470703Q247.9099540595703,120.51003047470704,247.9663200595703,120.37395067470703Q248.0226860595703,120.23787117470704,248.08566105957033,120.10472087470703Q248.14863705957032,119.97157077470703,248.21807005957032,119.84167097470703Q248.2875020595703,119.71177127470703,248.3632250595703,119.58543487470703Q248.43894805957032,119.45909857470703,248.52077905957032,119.33662987470703Q248.6026100595703,119.21416137470703,248.6903510595703,119.09585547470704Q248.77809305957032,118.97754957470703,248.8715350595703,118.86369177470704Q248.96497505957032,118.74983357470703,249.0638890595703,118.64069767470703Q249.1628050595703,118.53156187470704,249.2669560595703,118.42741087470704Q249.3711070595703,118.32325987470703,249.4802440595703,118.22434487470703Q249.58937905957032,118.12542977470703,249.7032370595703,118.03198887470703Q249.8170950595703,117.93854787470703,249.93540105957032,117.85080637470703Q250.0537070595703,117.76306457470703,250.1761750595703,117.68123377470702Q250.2986430595703,117.59940290470703,250.42498005957032,117.52367979470704Q250.55131705957032,117.44795680470703,250.68121705957032,117.37852394470703Q250.8111160595703,117.30909109470703,250.9442650595703,117.24611580470703Q251.0774160595703,117.18314045470703,251.2134960595703,117.12677434470703Q251.34957605957032,117.07040822470704,251.48825705957032,117.02078717470702Q251.6269400595703,116.97116607470703,251.7678900595703,116.92840954470704Q251.9088390595703,116.88565301470703,252.0517170595703,116.84986403470702Q252.1945930595703,116.81407506470703,252.3390550595703,116.78533987470703Q252.48351705957032,116.75660468670704,252.6292140595703,116.73499251170703Q252.7749120595703,116.71338032570704,252.9214940595703,116.69894321270704Q253.06807705957033,116.68450609870703,253.21519105957032,116.67727883670703Q253.3623050595703,116.67005157470703,253.50959805957032,116.67005157470703Q253.6568910595703,116.67005157470703,253.8040050595703,116.67727883670703Q253.95111805957032,116.68450609870703,254.09770005957031,116.69894321270704Q254.2442820595703,116.71338032570704,254.38997805957032,116.73499250370703Q254.5356750595703,116.75660468670704,254.6801380595703,116.78533987470703Q254.82459805957032,116.81407506470703,254.96747605957032,116.84986403470702Q255.11035305957031,116.88565301470703,255.2513050595703,116.92840954470704Q255.39225205957032,116.97116607470703,255.53093305957032,117.02078714470703Q255.6696130595703,117.07040822470704,255.80569505957033,117.12677434470703Q255.94177205957033,117.18314045470703,256.0749240595703,117.24611580470703Q256.2080750595703,117.30909115470703,256.33797605957034,117.37852400470703Q256.4678740595703,117.44795686470704,256.5942100595703,117.52367997470704Q256.7205470595703,117.59940302470703,256.8430160595703,117.68123387470703Q256.9654850595703,117.76306487470703,257.0837920595703,117.85080637470703Q257.2020970595703,117.93854797470703,257.31595605957034,118.03198887470703Q257.42981305957034,118.12542977470703,257.5389520595703,118.22434477470703Q257.6480860595703,118.32325987470703,257.7522370595703,118.42741087470704Q257.8563880595703,118.53156187470704,257.9553030595703,118.64069767470703Q258.0542180595703,118.74983357470703,258.1476610595703,118.86369177470704Q258.24110005957033,118.97754957470703,258.3288420595703,119.09585547470704Q258.4165840595703,119.21416137470703,258.49841305957034,119.33662987470703Q258.5802440595703,119.45909857470703,258.65596805957034,119.58543487470703Q258.73168905957033,119.71177147470704,258.80112305957033,119.84167147470703Q258.87055605957033,119.97157097470703,258.9335310595703,120.10472107470703Q258.9965060595703,120.23787117470704,259.0528720595703,120.37395067470703Q259.1092380595703,120.51003047470704,259.1588590595703,120.64871217470703Q259.2084810595703,120.78739357470702,259.2512400595703,120.92834327470703Q259.2939950595703,121.06929257470703,259.32978405957033,121.21217007470703Q259.3655700595703,121.35504767470704,259.39430605957034,121.49950937470703Q259.4230420595703,121.64397047470703,259.4446540595703,121.78966807470704Q259.4662670595703,121.93536567470703,259.4807050595703,122.08194827470703Q259.4951420595703,122.22853087470703,259.5023690595703,122.37564467470703Q259.5095980595703,122.52275947470703,259.5095980595703,122.67005157470703ZM260.0095980595703,146.11048857470703L264.16011405957033,157.52440657470703L264.1605830595703,157.52423857470703Q264.2259520595703,157.70399857470704,264.3179090595703,157.87171557470703Q264.40986605957033,158.03943657470703,264.5262720595703,158.19120757470702Q264.6426810595703,158.34297957470704,264.7808280595703,158.47527657470704Q264.9189760595703,158.60757457470703,265.0756420595703,158.71730757470704Q265.2323070595703,158.82704157470704,265.4038490595703,158.91165957470702Q265.5753860595703,158.99628057470704,265.75780505957033,159.05381057470703Q265.9402240595703,159.11134357470704,266.1292740595703,159.14044557470703Q266.31832305957033,159.16954757470702,266.5095980595703,159.16955157470704Q266.6323910595703,159.16955157470704,266.7545910595703,159.15751657470702Q266.87679305957033,159.14547757470703,266.99722305957033,159.12152057470703Q267.1176570595703,159.09756857470703,267.2351610595703,159.06192357470704Q267.3526650595703,159.02627957470702,267.4661100595703,158.97928657470703Q267.57955705957033,158.93229657470704,267.68785105957033,158.87441257470704Q267.79614405957034,158.81652857470704,267.8982410595703,158.74830657470704Q268.0003410595703,158.68008457470702,268.0952620595703,158.60218857470704Q268.1901820595703,158.52429157470704,268.27701005957033,158.43746157470702Q268.3638380595703,158.35063957470703,268.4417380595703,158.25571457470704Q268.5196360595703,158.16079757470703,268.5878540595703,158.05869257470704Q268.6560760595703,157.95659657470702,268.7139590595703,157.84830457470702Q268.7718430595703,157.74001357470704,268.8188320595703,157.62656357470703Q268.86582605957034,157.51312257470704,268.90147005957033,157.39561457470703Q268.9371150595703,157.27811057470703,268.9610690595703,157.15767657470704Q268.9850250595703,157.03724657470704,268.99706105957034,156.91504657470705Q269.0090980595703,156.79284657470703,269.0090980595703,156.67005157470703Q269.0090980595703,156.22970157470704,268.8586120595703,155.81586457470704L268.8590810595703,155.81569657470703L265.0095980595703,145.22961457470703L265.0095980595703,134.67005157470703Q265.0095980595703,132.80609157470704,263.6915780595703,131.48807157470702Q262.3735580595703,130.17005157470703,260.5095980595703,130.17005157470703L245.5095977595703,130.17005157470703Q243.6456370595703,130.17005157470703,242.3276176595703,131.48807157470702Q241.0095977595703,132.80609157470704,241.0095977595703,134.67005157470703L241.0095977595703,145.22961457470703L237.16011428957032,155.81569657470703L237.1605837295703,155.81586457470704Q237.01009774208032,156.22970157470704,237.01009774208032,156.67005157470703Q237.0100977420813,156.79284657470703,237.0221335165703,156.91504657470705Q237.0341692905703,157.03724657470704,237.05812492557033,157.15767657470704Q237.08208056557032,157.27811057470703,237.1177253695703,157.39561457470703Q237.1533701595703,157.51312257470704,237.20036083957032,157.62656357470703Q237.24735152957032,157.74001357470704,237.3052355395703,157.84830457470702Q237.3631195695703,157.95659657470702,237.4313394395703,158.05869257470704Q237.4995593395703,158.16079757470703,237.57745813957033,158.25571457470704Q237.65535687957032,158.35063957470703,237.74218433957031,158.43746157470702Q237.8290118595703,158.52429157470704,237.92393183957032,158.60218857470704Q238.0188517595703,158.68008457470702,238.1209499595703,158.74830657470704Q238.2230483595703,158.81652857470704,238.3313417595703,158.87441257470704Q238.43963505957032,158.93229657470704,238.5530804595703,158.97928657470703Q238.66652605957032,159.02627957470702,238.7840311595703,159.06192357470704Q238.90153635957031,159.09756857470703,239.0219693595703,159.12152057470703Q239.1424026595703,159.14547757470703,239.2646040595703,159.15751657470702Q239.38680555957032,159.16955157470704,239.5095977595703,159.16955157470704Q239.70087335957032,159.16954757470702,239.8899214595703,159.14044557470703Q240.07896945957032,159.11134357470704,240.2613878595703,159.05381057470703Q240.4438061595703,158.99628457470703,240.6153464595703,158.91166657470703Q240.7868871595703,158.82704957470702,240.9435543595703,158.71731157470703Q241.1002216595703,158.60757457470703,241.23836805957032,158.47527657470704Q241.3765139595703,158.34297957470704,241.49292135957032,158.19120757470702Q241.6093292595703,158.03943657470703,241.7012872595703,157.87171957470701Q241.7932453595703,157.70399857470704,241.8586120595703,157.52423857470703L241.8590812595703,157.52440657470703L246.0095977595703,146.11048857470703L246.0095977595703,139.67005157470703L246.5095977595703,139.67005157470703L246.5095977595703,147.26545857470703L240.5095977595703,167.67005157470703L246.5095977595703,167.67005157470703L246.5095977595703,177.67005157470703L246.5101976595703,177.67005157470703Q246.5101976595703,177.81740557470704,246.52464005957032,177.96404257470704Q246.53908345957032,178.11068757470701,246.56782915957032,178.25520357470702Q246.5965766595703,178.39972657470702,246.63934995957032,178.54073357470702Q246.68212315957032,178.68173957470702,246.73851205957033,178.81787157470703Q246.7949008595703,178.95400957470702,246.86436275957033,179.08396157470702Q246.9338235595703,179.21391257470702,247.01568705957033,179.33642557470702Q247.09755105957032,179.45894657470703,247.19103005957032,179.57284957470702Q247.28451005957032,179.68675657470703,247.3887010595703,179.79094657470702Q247.49289505957032,179.89514157470703,247.6067990595703,179.98861657470704Q247.72070305957033,180.08209657470704,247.8432200595703,180.16395557470702Q247.9657380595703,180.24582257470703,248.0956900595703,180.31528457470702Q248.2256410595703,180.38474257470705,248.3617750595703,180.44112757470702Q248.4979110595703,180.49752057470704,248.6389180595703,180.54029857470704Q248.7799240595703,180.58306857470703,248.9244440595703,180.61181657470703Q249.0689640595703,180.64056757470703,249.21560505957032,180.65501357470703Q249.3622470595703,180.66945257470704,249.50959805957032,180.66945257470704Q249.6569490595703,180.66945257470704,249.80359105957032,180.65501357470703Q249.9502310595703,180.64056757470703,250.09475005957032,180.61181657470703Q250.2392710595703,180.58307657470704,250.38027805957032,180.54029857470704Q250.52128305957032,180.49752457470703,250.65741705957032,180.44113157470701Q250.79355205957032,180.38474257470705,250.92350505957032,180.31528457470702Q251.05345705957032,180.24582657470702,251.1759740595703,180.16395957470704Q251.29849205957032,180.08209957470703,251.4123960595703,179.98862057470703Q251.5263000595703,179.89514157470703,251.6304930595703,179.79094657470702Q251.73468705957032,179.68675657470703,251.82816505957032,179.57285357470704Q251.92164405957033,179.45894657470703,252.00350705957032,179.33642557470702Q252.08537105957032,179.21391257470702,252.1548310595703,179.08395757470703Q252.2242920595703,178.95400657470702,252.2806800595703,178.81786757470704Q252.33707005957032,178.68173257470704,252.3798450595703,178.54072557470704Q252.4226190595703,178.39972257470703,252.45136405957032,178.25520357470702Q252.4801120595703,178.11068757470701,252.4945550595703,177.96404257470704Q252.5089990595703,177.81740557470704,252.5089980595703,177.67005157470703L252.50959805957032,177.67005157470703L252.50959805957032,167.67005157470703L253.50959805957032,167.67005157470703L253.50959805957032,177.67005157470703L253.51019705957032,177.67005157470703Q253.51019705957032,177.81740557470704,253.52463905957032,177.96404257470704Q253.53908305957032,178.11068757470701,253.5678290595703,178.25520357470702Q253.5965770595703,178.39972657470702,253.63935105957032,178.54073357470702Q253.6821230595703,178.68173957470702,253.7385100595703,178.81787157470703Q253.79490105957032,178.95400957470702,253.8643610595703,179.08396157470702Q253.9338230595703,179.21391257470702,254.01568605957033,179.33642557470702Q254.09754905957033,179.45894657470703,254.19102905957033,179.57284957470702Q254.28450805957033,179.68675657470703,254.3887000595703,179.79094657470702Q254.49289305957032,179.89514157470703,254.6067980595703,179.98861657470704Q254.7207010595703,180.08209657470704,254.84321805957032,180.16395557470702Q254.9657360595703,180.24582257470703,255.0956900595703,180.31528457470702Q255.2256410595703,180.38474257470705,255.3617740595703,180.44112757470702Q255.4979090595703,180.49752057470704,255.6389160595703,180.54029857470704Q255.7799220595703,180.58306857470703,255.9244420595703,180.61181657470703Q256.0689640595703,180.64056757470703,256.2156070595703,180.65501357470703Q256.36224705957034,180.66945257470704,256.5095980595703,180.66945257470704Q256.6569480595703,180.66945257470704,256.8035910595703,180.65501357470703Q256.95023305957034,180.64056757470703,257.0947510595703,180.61181657470703Q257.23927305957034,180.58307657470704,257.3802790595703,180.54029857470704Q257.5212860595703,180.49752457470703,257.6574170595703,180.44113157470701Q257.7935520595703,180.38474257470705,257.9235060595703,180.31528457470702Q258.0534570595703,180.24582657470702,258.1759740595703,180.16395957470704Q258.2984940595703,180.08209957470703,258.4123990595703,179.98862057470703Q258.5263020595703,179.89514157470703,258.6304930595703,179.79094657470702Q258.7346880595703,179.68675657470703,258.8281650595703,179.57285357470704Q258.92164205957033,179.45894657470703,259.0035060595703,179.33642557470702Q259.0853710595703,179.21391257470702,259.1548310595703,179.08395757470703Q259.2242930595703,178.95400657470702,259.28068005957033,178.81786757470704Q259.3370700595703,178.68173257470704,259.3798450595703,178.54072557470704Q259.4226190595703,178.39972257470703,259.4513630595703,178.25520357470702Q259.48011205957033,178.11068757470701,259.4945560595703,177.96404257470704Q259.50899905957033,177.81740557470704,259.50899905957033,177.67005157470703L259.5095980595703,177.67005157470703L259.5095980595703,167.67005157470703L266.5095980595703,167.67005157470703L259.5095980595703,146.93113757470704L259.5095980595703,139.67005157470703L260.0095980595703,139.67005157470703L260.0095980595703,146.11048857470703Z" fill-rule="evenodd" fill="currentColor" fill-opacity="1"/></g></g></g></svg>\n',
};

function metroExitFacilityIcon(kind: string, x: number, y: number, color: string): string {
  const aliases: Record<string, string> = {
    elevator: 'accessible-elevator',
    lift: 'wheelchair-lift',
    stairs: 'stairs-two-way',
    accessible: 'wheelchair',
    toilet: 'restroom',
  };
  const asset = metroExitFacilityAssets[aliases[kind] || kind];
  if (!asset) return '';
  const data = Buffer.from(asset.replace(/currentColor/g, color)).toString('base64');
  return `<image data-facility-icon="${escapeXml(kind)}" x="${x}" y="${y}" width="20" height="20" href="data:image/svg+xml;base64,${data}"/>`;
}

function buildMetroExitCard(card: MetroExitCard): CardFrame {
  const color = '#168F78';
  let y = 180;
  const parts: string[] = [];
  const heading = (label: string) => {
    parts.push(
      `<text x="40" y="${y}" font-size="12" font-weight="700" fill="${color}">${escapeXml(label)}</text>`,
    );
    y += 26;
  };
  const paragraph = (text: string, x = 40) => {
    for (const line of wrapPlainText(text, 38, 100)) {
      parts.push(
        `<text x="${x}" y="${y}" font-size="15" fill="${colors.text}">${escapeXml(line)}</text>`,
      );
      y += 24;
    }
  };
  heading('出口说明');
  paragraph(card.description || '暂未收录出口说明');
  y += 20;
  heading('设施');
  const facilities = card.facilities?.length
    ? card.facilities
    : card.accessible
      ? ['无障碍设施']
      : [];
  if (!facilities.length) paragraph('暂未收录设施信息');
  facilities.forEach((facility, index) => {
    const kind =
      card.facilityIcons?.[index] ||
      metroExitFacilityKinds({ facilities: [facility] })[0] ||
      'info';
    parts.push(metroExitFacilityIcon(kind, 40, y - 16, color));
    paragraph(facility, 70);
  });
  y += 20;
  heading('附近地标');
  if (!card.landmarks?.length) paragraph('暂未收录地标信息');
  for (const landmark of card.landmarks ?? []) {
    parts.push(
      `<circle data-landmark-bullet="true" cx="45" cy="${y - 5}" r="2.5" fill="${color}"/>`,
    );
    paragraph(landmark, 60);
    y += 5;
  }
  const status =
    card.status === 'closed'
      ? '暂停使用'
      : card.status === 'reserved'
        ? '预留出口'
        : card.status === 'open'
          ? '开放'
          : '';
  if (status) {
    y += 20;
    heading('状态');
    paragraph(status);
  }
  y += 20;
  parts.push(
    buildShareQrRegion({
      y,
      qrDataUrl: card.qrDataUri,
      caption: card.qrCaption || '扫码打开 CGo OpenMap',
      detail: [card.dataSource, card.updatedAt].filter(Boolean).join(' · '),
    }),
  );
  const badgeSize = Math.min(40, 76 / Math.max(1, estimateTextWidth(card.code, 1)));
  parts.unshift(
    `<g data-exit-badge="true"><rect x="40" y="40" width="88" height="88" rx="16" fill="${color}"/>${metroExitCodeText(card.code, 84, 98, badgeSize, '#FFFFFF', 'middle')}</g>`,
  );
  return {
    height: y + 190,
    color,
    icon: 'train',
    title: `${card.code} 出口`,
    eyebrow: `${card.city} · ${card.name}站`,
    footer: card.footer || 'CGo OpenMap · AGPL-3.0 / ODbL',
    body: parts.join(''),
  };
}

function buildShareQrRegion({
  y,
  qrDataUrl,
  caption,
  detail,
}: {
  y: number;
  qrDataUrl?: string;
  caption: string;
  detail?: string;
}): string {
  return [
    qrDataUrl?.startsWith('data:image/')
      ? `<image x="600" y="${y}" width="72" height="72" href="${qrDataUrl}"/>`
      : `<rect x="600" y="${y}" width="72" height="72" rx="4" fill="${colors.surfaceMuted}" stroke="${colors.borderSubtle}"/>`,
    `<text x="40" y="${y + 36}" font-size="14" fill="${colors.textSecondary}">${escapeXml(caption)}</text>`,
    detail
      ? `<text x="40" y="${y + 60}" font-size="12" fill="${colors.textMuted}">${escapeXml(clipTextToWidth(detail, 540, 12))}</text>`
      : '',
  ].join('');
}

function buildPoiCard(card: PoiCard): CardFrame {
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
    buildShareQrRegion({
      y: qrY,
      qrDataUrl: card.qrDataUrl,
      caption: '扫码在雨城通地图查看',
      detail: shortText(card.shareUrl, 64),
    }),
  ].join('');

  return {
    height,
    color,
    icon: 'explore',
    iconDataUri: card.iconDataUri,
    title: shortText(card.label, 18),
    eyebrow: `随机地点 · ${displayDate(card.date)}`,
    footer: card.footer || '在雨城通地图查看',
    body,
  };
}

function buildSignageCard(card: SignageCard): CardFrame {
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
    buildShareQrRegion({
      y: qrY,
      qrDataUrl: card.qrDataUrl,
      caption: '扫码在雨城通继续编辑（30 天内）',
      detail: shortText(card.shareUrl || '', 64),
    }),
  ].join('');

  return {
    height,
    color,
    icon,
    title: shortText(card.title || '随机物料', 18),
    eyebrow: shortText(card.eyebrow || `城市物料 · ${displayDate(card.date)}`, 40),
    footer: card.footer || '雨城通 · 随机生成，非正式物料',
    body,
  };
}

function normalizeSignageColor(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text : undefined;
}

function buildDiceCard(card: DiceCard): CardFrame {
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

  return {
    height,
    color,
    icon: 'casino',
    title: '掷骰子',
    eyebrow: `${card.count}d${card.sides}${bonusText} · ${displayDate(card.date)}`,
    footer: card.footer || '由本机随机生成',
    body,
  };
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

function buildCoupletCard(card: CoupletCard): CardFrame {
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

  return {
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
  };
}

interface CardFrame {
  height: number;
  color: string;
  icon: string;
  /** 车次、车组与漫游共用的标题图标。 */
  iconTile?: LiveryIconTile;
  /** 有 POI 自己的图标时替代 Material Symbol。 */
  iconDataUri?: string;
  title: string;
  eyebrow: string;
  footer: string;
  body: string;
}

function wrapCardSvg(height: number, content: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${height}" viewBox="0 0 720 ${height}"><g font-family="${fontFamily}">${content}</g></svg>`;
}

function renderPanel(color: string, fullHeight: number): string {
  return [
    '<defs>',
    `<linearGradient id="share-tint" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${color}" stop-opacity="0.14"/>
      <stop offset="55%" stop-color="${color}" stop-opacity="0"/>
      <stop offset="100%" stop-color="${color}" stop-opacity="0.035"/>
    </linearGradient>`,
    '</defs>',
    `<rect width="720" height="${fullHeight}" fill="${colors.surfacePanel}"/>`,
    `<rect width="720" height="${fullHeight}" fill="url(#share-tint)"/>`,
    `<rect x="0.5" y="0.5" width="719" height="${fullHeight - 1}" fill="none" stroke="${colors.borderSubtle}"/>`,
  ].join('');
}

/** 保留原卡片正文和各自的来源，整张图只绘制一次品牌、发送人和时间。 */
function buildBatchSvg(batch: BatchCard): string {
  const sections: string[] = [];
  let top = 0;
  for (const [index, item] of batch.items.entries()) {
    const { height, content } = buildBatchSection(item);
    // SVG 的渐变和裁剪路径 ID 在整张图中共享，同类卡片也必须各自引用自己的定义。
    const scoped = content.replace(/( id="|="url\(#)/g, `$1item${index}-`);
    sections.push(
      `<g transform="translate(0,${top})">${scoped}`,
      `<text x="680" y="57" text-anchor="end" font-size="18" font-weight="600" fill="${colors.textMuted}">${index + 1} / ${batch.items.length}</text>`,
      '</g>',
    );
    top += height;
  }
  const height = top + 104;
  sections.push(
    `<rect y="${top}" width="720" height="104" fill="${colors.surfacePanel}"/>`,
    renderFooter(batch.footer || '雨城通 · 问一问', height),
  );
  return wrapCardSvg(height, sections.join(''));
}

function buildBatchSection(item: BatchCard['items'][number]) {
  if (item.card) {
    try {
      const frame = buildCardFrame(item.card);
      // 单卡页脚分隔线位于 frame.height - 76；在其下仅保留一行来源。
      const height = frame.height - 28;
      const content = [
        renderPanel(frame.color, height),
        renderHeader(frame, 444),
        frame.body,
        `<text x="680" y="${height - 20}" text-anchor="end" font-size="14" fill="${colors.textMuted}">${escapeXml(clipTextToWidth(frame.footer, 640, 14))}</text>`,
      ].join('');
      return { height, content };
    } catch {
      // 单项模板缺少数据时就地显示这条的文字，不丢掉其他指令的卡片。
    }
  }
  const lines = batchTextLines(item.reply);
  const height = 92 + lines.length * 30;
  const content = [
    renderPanel(colors.accentGray, height),
    `<text x="40" y="57" font-size="24" font-weight="700" fill="${colors.text}">${escapeXml(item.label)}</text>`,
    ...lines.map(
      (line, i) =>
        `<text x="40" y="${94 + i * 30}" font-size="19" fill="${colors.textSecondary}" xml:space="preserve">${escapeXml(line)}</text>`,
    ),
  ].join('');
  return { height, content };
}

function batchTextLines(reply: string): string[] {
  const lines: string[] = [];
  // 跨城候选等可能有数百行。限制单项画布开销，不让长列表挤掉后面的结果。
  const maxLines = 120;
  for (const paragraph of reply.split(/\r\n?|\n/u)) {
    const chars = Array.from(paragraph.replace(/[\u0000-\u001f\ufffe\uffff]/gu, ' '));
    for (let start = 0; start < Math.max(1, chars.length); start += 32) {
      if (lines.length === maxLines) {
        lines.push('（内容较长，更多结果请查看文字回复）');
        return lines;
      }
      lines.push(chars.slice(start, start + 32).join(''));
    }
  }
  return lines;
}

export function renderQqBotCardPng(card: QqBotCard | BatchCard): Buffer {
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

function renderHeader(header: CardFrame, textWidth = 528): string {
  const iconBlock = header.iconTile
    ? renderLiveryIconTile({ x: 40, y: 40, size: 88, ...header.iconTile })
    : [
        `<rect x="40" y="40" width="88" height="88" rx="14" fill="${header.color}"/>`,
        header.iconDataUri?.startsWith('data:image/')
          ? `<rect x="50" y="50" width="68" height="68" rx="16" fill="#FFFFFF" fill-opacity="0.94"/>
             <image x="58" y="58" width="52" height="52" href="${header.iconDataUri}" preserveAspectRatio="xMidYMid meet"/>`
          : renderMaterialIcon(header.icon, 40, 40, 88),
      ].join('');
  return [
    iconBlock,
    `<text x="152" y="78" font-size="34" font-weight="700" fill="${colors.text}">${escapeXml(clipTextToWidth(header.title, textWidth, 34))}</text>`,
    `<text x="152" y="108" font-size="14" font-weight="600" fill="${colors.textMuted}">${escapeXml(clipTextKeepingTail(header.eyebrow, textWidth, 14))}</text>`,
  ].join('');
}

// 入口也接受未经过 normalizeCard 的本地卡片，所以读文件前必须重新校验标识。
const liveryIds = new Set([
  'CR450AF',
  'CR450BF',
  'CR400AF',
  'CR400AF-Z',
  'CR400BF',
  'CR400BF-Z',
  'CR400BF-C-5162',
  'CR400BF-Z-0524',
  'CR300AF',
  'CR300BF',
  'CRH380',
  'CRH380A-MTR',
  'CRH1',
  'CRH2A',
  'CRH6',
  'CJ1',
  'CR220J',
  'CR200J',
  'CR200JS',
  'CR200J-C',
  'CR200J3-B',
  'LCR200J3-B',
  '25T',
  '25T-arknights',
  '25K',
  '25G',
  '25B',
]);

function normalizeLiveryId(value: unknown): string | undefined {
  return typeof value === 'string' && liveryIds.has(value) ? value : undefined;
}

function renderLiveryIconTile(
  input: LiveryIconTile & { x: number; y: number; size: number },
): string {
  const id = normalizeLiveryId(input.liveryId);
  const svg = id && getCardTemplateDataUri(`train-liveries/${id}.svg`);
  if (svg) {
    return `<image x="${input.x}" y="${input.y}" width="${input.size}" height="${input.size}" href="${svg}"/>`;
  }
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
  const liveryId = normalizeLiveryId(tile.liveryId);
  return {
    ...(liveryId ? { liveryId } : {}),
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

/** 换乘线路 chip：兼容「线路名」字符串或 { name, color } 对象。 */
function normalizeTransferChips(
  value: unknown,
  maxItems: number,
): Array<{ name: string; color?: string }> {
  const items = Array.isArray(value) ? value : [];
  return items
    .map((item) => {
      if (typeof item === 'string') {
        return { name: cleanText(item, 20) };
      }
      if (!item || typeof item !== 'object') {
        return null;
      }
      const record = item as Record<string, unknown>;
      const name = cleanText(record.name, 20);
      if (!name) {
        return null;
      }
      const color = normalizeColor(record.color);
      return { name, ...(color ? { color } : {}) };
    })
    .filter((item): item is { name: string; color?: string } => Boolean(item))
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
