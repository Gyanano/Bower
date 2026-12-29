import type { OfficialLocale } from "./official-effects.js";

export const OFFICIAL_UPGRADE_NOTICE =
  "升级后，特效调参与复制需联网，本地 Vault 仍可离线使用" as const;

export interface OfficialCopyStrings {
  readonly upgradeNotice: string;
  readonly offlinePreview: string;
  readonly unavailableWithCache: string;
  readonly firstRunNoCache: string;
  readonly retry: string;
  readonly openLocalVault: string;
  readonly reconnected: string;
  readonly backToOnlinePreview: string;
  readonly loading: string;
  readonly cardLoadFailed: string;
  readonly offlineDisabledHint: string;
  readonly officialLibrary: string;
  readonly mySubmissions: string;
  readonly offlineGallery: string;
  readonly logoutConfirmTitle: string;
  readonly logoutConfirmMessage: string;
  readonly logoutBoth: string;
  readonly logoutDesktopOnly: string;
  readonly logoutCancel: string;
  readonly openExternalTitle: string;
  readonly openExternalMessage: string;
  readonly openExternalConfirm: string;
  readonly openExternalCancel: string;
  readonly singleInstanceHint: string;
  readonly onlinePreview: string;
  readonly allCategories: string;
  readonly allStyles: string;
  readonly categoryLabel: string;
  readonly styleLabel: string;
  readonly clearStyle: string;
  readonly invalidStyleRemoved: string;
  readonly loadMore: (remaining: number) => string;
  readonly noResults: string;
  readonly readOnlyBadge: string;
  readonly videoUnavailable: string;
  readonly noVideoCoverOnly: string;
  readonly cacheRefreshing: string;
  readonly cacheUpdated: string;
  readonly missingFirstRunDetail: string;
}

const COPY: Record<OfficialLocale, OfficialCopyStrings> = {
  zh: {
    upgradeNotice: OFFICIAL_UPGRADE_NOTICE,
    offlinePreview: "离线预览 · 仅可查看已缓存的封面和视频",
    unavailableWithCache: "特效库暂时无法连接，正在显示上次缓存",
    firstRunNoCache: "首次浏览需要联网",
    retry: "重试",
    openLocalVault: "打开本地 Vault",
    reconnected: "已联网",
    backToOnlinePreview: "回到在线预览",
    loading: "正在连接特效库…",
    cardLoadFailed: "这张卡片加载失败，点此重试",
    offlineDisabledHint: "离线只读：调参、复制与购买已停用，不会排队扣次",
    officialLibrary: "特效库",
    mySubmissions: "我发布的",
    offlineGallery: "离线预览",
    logoutConfirmTitle: "同时退出内嵌工坊？",
    logoutConfirmMessage:
      "桌面端「我发布的」与内嵌工坊彼此独立。是否同时退出内嵌工坊的官网账号，避免下一位使用者沿用上一个账号？",
    logoutBoth: "同时退出内嵌工坊",
    logoutDesktopOnly: "仅退出桌面账号",
    logoutCancel: "取消",
    openExternalTitle: "在浏览器中打开外部链接？",
    openExternalMessage: "即将在系统浏览器打开 Bower 官方页面。",
    openExternalConfirm: "打开",
    openExternalCancel: "取消",
    singleInstanceHint: "在同一窗口内只打开一个搜索框",
    onlinePreview: "在线预览",
    allCategories: "分类：全部",
    allStyles: "风格：全部",
    categoryLabel: "分类",
    styleLabel: "风格",
    clearStyle: "清除风格",
    invalidStyleRemoved: "风格已失效，已移除该筛选条件",
    loadMore: (remaining) => `加载更多特效（还有 ${remaining} 个）`,
    noResults: "没有匹配的特效，试试清除筛选或更换关键词",
    readOnlyBadge: "离线只读",
    videoUnavailable: "视频未缓存，仅显示封面",
    noVideoCoverOnly: "该特效暂无演示视频，仅显示封面",
    cacheRefreshing: "正在后台校验特效目录…",
    cacheUpdated: "特效目录已更新",
    missingFirstRunDetail: "首次浏览需要联网，联网后会自动缓存公开目录",
  },
  en: {
    upgradeNotice:
      "After upgrading, effect tuning and copying require an internet connection; the local Vault remains fully offline.",
    offlinePreview: "Offline preview · only cached covers and videos can be viewed",
    unavailableWithCache:
      "The effects library is temporarily unreachable. Showing the last cached copy",
    firstRunNoCache: "First-time browsing requires an internet connection",
    retry: "Retry",
    openLocalVault: "Open local Vault",
    reconnected: "Online again",
    backToOnlinePreview: "Back to online preview",
    loading: "Connecting to the effects library…",
    cardLoadFailed: "This card failed to load. Click to retry",
    offlineDisabledHint:
      "Offline read-only: tuning, copying and purchasing are disabled and nothing is queued",
    officialLibrary: "Effects library",
    mySubmissions: "My submissions",
    offlineGallery: "Offline preview",
    logoutConfirmTitle: "Also sign out of the embedded workshop?",
    logoutConfirmMessage:
      "Desktop “My submissions” and the embedded workshop keep separate sessions. Also sign out the website account in the embedded workshop so the next person cannot inherit it?",
    logoutBoth: "Sign out of both",
    logoutDesktopOnly: "Desktop account only",
    logoutCancel: "Cancel",
    openExternalTitle: "Open external link in browser?",
    openExternalMessage: "This will open an official Bower page in your system browser.",
    openExternalConfirm: "Open",
    openExternalCancel: "Cancel",
    singleInstanceHint: "Only one search palette opens in this window",
    onlinePreview: "Online preview",
    allCategories: "Category: All",
    allStyles: "Style: All",
    categoryLabel: "Category",
    styleLabel: "Style",
    clearStyle: "Clear style",
    invalidStyleRemoved: "The style filter is no longer available and was removed",
    loadMore: (remaining) => `Load more effects (${remaining} remaining)`,
    noResults: "No matching effects. Try clearing filters or changing the query",
    readOnlyBadge: "Offline read-only",
    videoUnavailable: "Video not cached — showing cover only",
    noVideoCoverOnly: "No demo video — showing cover only",
    cacheRefreshing: "Checking the effects catalog in the background…",
    cacheUpdated: "Effects catalog updated",
    missingFirstRunDetail:
      "First-time browsing requires a connection; the public catalog is cached automatically when online",
  },
  ja: {
    upgradeNotice:
      "アップグレード後、エフェクトの調整とコピーにはインターネット接続が必要です。ローカル Vault はオフラインでもそのまま使えます。",
    offlinePreview: "オフラインプレビュー · キャッシュ済みのカバーと動画のみ表示できます",
    unavailableWithCache:
      "エフェクトライブラリに一時的に接続できません。前回のキャッシュを表示しています",
    firstRunNoCache: "初回の閲覧にはインターネット接続が必要です",
    retry: "再試行",
    openLocalVault: "ローカル Vault を開く",
    reconnected: "オンラインに戻りました",
    backToOnlinePreview: "オンラインプレビューに戻る",
    loading: "エフェクトライブラリに接続しています…",
    cardLoadFailed: "このカードを読み込めませんでした。クリックで再試行",
    offlineDisabledHint:
      "オフライン読み取り専用：調整、コピー、購入は無効で、キューに積まれることはありません",
    officialLibrary: "エフェクトライブラリ",
    mySubmissions: "自分の投稿",
    offlineGallery: "オフラインプレビュー",
    logoutConfirmTitle: "埋め込みワークショップもログアウトしますか？",
    logoutConfirmMessage:
      "デスクトップの「自分の投稿」と埋め込みワークショップのセッションは別です。次の利用者が前のアカウントを引き継がないよう、埋め込み側のサイトアカウントもログアウトしますか？",
    logoutBoth: "両方ログアウト",
    logoutDesktopOnly: "デスクトップのみ",
    logoutCancel: "キャンセル",
    openExternalTitle: "外部リンクをブラウザーで開きますか？",
    openExternalMessage: "Bower の公式ページをシステムのブラウザーで開きます。",
    openExternalConfirm: "開く",
    openExternalCancel: "キャンセル",
    singleInstanceHint: "このウィンドウでは検索パレットを 1 つだけ開きます",
    onlinePreview: "オンラインプレビュー",
    allCategories: "カテゴリー：すべて",
    allStyles: "スタイル：すべて",
    categoryLabel: "カテゴリー",
    styleLabel: "スタイル",
    clearStyle: "スタイルをクリア",
    invalidStyleRemoved: "利用できないスタイルだったため、フィルターを外しました",
    loadMore: (remaining) => `さらに表示（残り ${remaining} 件）`,
    noResults: "一致するエフェクトがありません。フィルターをクリアするか検索語を変えてください",
    readOnlyBadge: "オフライン読み取り専用",
    videoUnavailable: "動画は未キャッシュのためカバーのみ表示",
    noVideoCoverOnly: "デモ動画がないためカバーのみ表示",
    cacheRefreshing: "バックグラウンドでカタログを確認しています…",
    cacheUpdated: "エフェクトカタログを更新しました",
    missingFirstRunDetail:
      "初回閲覧には接続が必要です。オンラインになると公開カタログが自動的にキャッシュされます",
  },
};

export function getOfficialCopy(locale: OfficialLocale | string = "zh"): OfficialCopyStrings {
  if (locale === "en" || locale === "ja") return COPY[locale];
  return COPY.zh;
}
