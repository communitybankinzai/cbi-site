const INZAI_BOUNDS = L.latLngBounds([35.735, 140.055], [35.875, 140.245]);
const STORAGE_KEY = "inzai-disaster-records-v1";
const SEARCH_LOG_KEY = "inzai-disaster-search-log-v1";
const WORK_LOG_KEY = "inzai-disaster-work-log-v1";
const OPERATOR_KEY = "inzai-disaster-operator-v1";
const GUIDE_SEEN_KEY = "inzai-disaster-guide-seen-v1";
const SOURCE_CHECKED_AT = "2026-08-15";
const APP_CONFIG = window.CBI_DISASTER_CONFIG || {};
const PUBLIC_VIEW = new URLSearchParams(window.location.search).get("view") === "public";
const INZAI_CITY_CODE = "1223100";
// ⚠ 2026-09-23 追加：CiDAO（Vercel）の関数呼び出しが無料枠 100万回/月 に達したため、
// CiDAO から取る情報（公式発表・避難所・SNS巡回・水位・避難情報・通行止め）の取り直しを 2倍の間隔に延ばしている。
// **次の災害のときは 1 に戻す**（気象庁から直接取る雨雲・キキクル・警報は対象外なので影響しない）。
// CiDAO の API を読み直す間隔の倍率（基準は 5分）。注意報・警報が出ている間は 2（10分）、平常時は 3（15分）。
// 2026-11-06: Vercel の使用量削減。警報中の間隔はこれまでどおり。判定は pg_cron の巡回モードと同じ
// （雨・風・土砂の注意報か、いずれかの警報が出ていれば「警報中」）。在席の合図は 150→300 秒（CiDAO 側は 600 秒まで待つ）
const CIDAO_POLL_SLOWDOWN = 2;
const CIDAO_POLL_SLOWDOWN_CALM = 3;
const CIDAO_FAST_ADVISORY_CODES = new Set(["10", "29", "18", "15", "19", "13"]);
function cidaoPollFactor() {
  const state = (typeof weatherWarnState !== "undefined" && weatherWarnState) ? weatherWarnState : null;
  const active = (state && state.ok && Array.isArray(state.active)) ? state.active : [];
  const alert = active.some(w => Number(w.level) >= 30 || CIDAO_FAST_ADVISORY_CODES.has(String(w.code)));
  return alert ? CIDAO_POLL_SLOWDOWN : CIDAO_POLL_SLOWDOWN_CALM;
}
// baseMs ごとに数え、倍率に達した回だけ fn を呼ぶ（倍率は呼ぶたびに見直すので、警報が出たら次の区切りから10分間隔になる）
function cidaoPollInterval(fn, baseMs) {
  let count = 0;
  return setInterval(() => { count += 1; if (count % cidaoPollFactor() !== 0) return; fn(); }, baseMs);
}

const weatherWarningDefinitions = {
  "33": { name: "レベル5大雨特別警報", element: "rain", level: 50, alertLevel: 5 },
  "43": { name: "レベル4大雨危険警報", element: "rain", level: 40, alertLevel: 4 },
  "03": { name: "レベル3大雨警報", element: "rain", level: 30, alertLevel: 3 },
  "10": { name: "レベル2大雨注意報", element: "rain", level: 20, alertLevel: 2 },
  "39": { name: "レベル5土砂災害特別警報", element: "landslide", level: 50, alertLevel: 5 },
  "49": { name: "レベル4土砂災害危険警報", element: "landslide", level: 40, alertLevel: 4 },
  "09": { name: "レベル3土砂災害警報", element: "landslide", level: 30, alertLevel: 3 },
  "29": { name: "レベル2土砂災害注意報", element: "landslide", level: 20, alertLevel: 2 },
  "38": { name: "レベル5高潮特別警報", element: "tide", level: 50, alertLevel: 5 },
  "48": { name: "レベル4高潮危険警報", element: "tide", level: 40, alertLevel: 4 },
  "08": { name: "レベル3高潮警報", element: "tide", level: 30, alertLevel: 3 },
  "19": { name: "レベル2高潮注意報", element: "tide", level: 20, alertLevel: 2 },
  "35": { name: "暴風特別警報", element: "wind", level: 50 },
  "05": { name: "暴風警報", element: "wind", level: 30 },
  "15": { name: "強風注意報", element: "wind", level: 20 },
  "32": { name: "暴風雪特別警報", element: "windSnow", level: 50 },
  "02": { name: "暴風雪警報", element: "windSnow", level: 30 },
  "13": { name: "風雪注意報", element: "windSnow", level: 20 },
  "36": { name: "大雪特別警報", element: "snow", level: 50 },
  "06": { name: "大雪警報", element: "snow", level: 30 },
  "12": { name: "大雪注意報", element: "snow", level: 20 },
  "37": { name: "波浪特別警報", element: "wave", level: 50 },
  "07": { name: "波浪警報", element: "wave", level: 30 },
  "16": { name: "波浪注意報", element: "wave", level: 20 },
  "14": { name: "雷注意報", element: "thunder", level: 20 },
  "17": { name: "融雪注意報", element: "snowMelt", level: 20 },
  "20": { name: "濃霧注意報", element: "fog", level: 20 },
  "21": { name: "乾燥注意報", element: "dry", level: 20 },
  "22": { name: "なだれ注意報", element: "avalanche", level: 20 },
  "23": { name: "低温注意報", element: "cold", level: 20 },
  "24": { name: "霜注意報", element: "frost", level: 20 },
  "25": { name: "着氷注意報", element: "ice", level: 20 },
  "26": { name: "着雪注意報", element: "snowAccretion", level: 20 }
};

const weatherWarningActions = {
  rain: "低い土地の浸水や中小河川の増水に警戒し、キキクルと印西市の避難情報を確認してください。",
  landslide: "がけや急斜面から離れ、土砂キキクルと印西市の避難情報を確認してください。",
  tide: "海岸・河口付近から離れ、高潮と河川の情報を確認してください。",
  wind: "飛来物、倒木、停電に注意し、屋外物を固定して不要不急の外出を控えてください。",
  windSnow: "暴風雪による視界不良と交通障害に警戒し、不要不急の外出を控えてください。",
  snow: "積雪や路面凍結、交通障害に注意し、移動予定と備蓄を確認してください。",
  wave: "海岸や河口付近には近づかず、最新の波浪情報を確認してください。",
  thunder: "屋外活動を控えて頑丈な建物内へ移り、落雷、突風、ひょう、急な強い雨に注意してください。",
  snowMelt: "融雪による浸水や土砂災害に注意し、斜面や増水した水路に近づかないでください。",
  fog: "視界不良に注意し、運転時は速度を落として十分な車間距離を確保してください。",
  dry: "火の取り扱いと延焼に注意し、屋外での火気使用を控えてください。",
  avalanche: "積雪のある斜面や谷筋に近づかず、最新の道路・気象情報を確認してください。",
  cold: "水道管の凍結、農作物、体調管理に注意してください。",
  frost: "農作物の霜害に注意し、必要な保護対策を行ってください。",
  ice: "電線や設備への着氷と交通障害に注意してください。",
  snowAccretion: "電線や樹木への着雪、停電、交通障害に注意してください。"
};

const statusLabels = {
  unconfirmed: "未確認",
  corroborated: "複数根拠",
  verified: "確認済",
  actioning: "対応中",
  resolved: "解消済"
};

const categoryLabels = {
  road_flood: "道路冠水",
  inundation: "浸水",
  river: "河川増水",
  landslide: "土砂",
  traffic: "道路通行情報",
  rescue_request: "救助・安否確認要請",
  earthquake_damage: "地震被害",
  lifeline: "ライフライン",
  shelter: "避難所",
  other: "その他"
};

const passabilityLabels = {
  none: "該当なし・未設定",
  closed: "通行止め",
  impassable: "通行不能・通れない",
  restricted: "通行注意・規制あり",
  reopened: "通行再開",
  passed: "通行実績あり"
};

const passabilityModeLabels = {
  unknown: "不明",
  all: "全般",
  "passenger-car": "乗用車",
  "large-vehicle": "大型車",
  motorcycle: "二輪車",
  bicycle: "自転車",
  pedestrian: "歩行者"
};

const roadDirectionLabels = {
  unknown: "方向不明",
  both: "両方向",
  up: "上り",
  down: "下り"
};

const sourceLabels = {
  official: "公式",
  staff: "職員確認",
  citizen: "住民通報",
  sns: "SNS",
  news: "報道",
  web: "Web"
};

const photoLabels = {
  "needs-photo": "写真待ち",
  "has-photo": "写真リンクあり",
  "official-verified": "職員写真確認済",
  unavailable: "取得不可"
};

const locationStatusLabels = {
  unknown: "場所未特定",
  asked: "投稿者へ確認中",
  identified: "場所判明・ピン未設定",
  pinned: "ピン設定済"
};

const locationContactLabels = {
  comment: "投稿コメント",
  dm: "DM",
  phone: "電話・通報",
  onsite: "現地確認",
  other: "その他"
};

const platformLabels = {
  instagram: "Instagram",
  threads: "Threads",
  x: "X",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
  bluesky: "Bluesky",
  "yahoo-realtime": "Yahoo!リアルタイム検索",
  web: "Web検索",
  other: "その他"
};

const searchMethodLabels = {
  "manual-search": "画面検索",
  screenshot: "スクショ登録",
  link: "投稿リンク登録",
  api: "連携API",
  json: "JSON取込",
  host: "CBI連携"
};

const alignmentLabels = {
  expected: "想定内被害",
  unexpected: "想定外被害",
  highRisk: "高リスク未確認",
  uncertain: "情報不確実",
  resolved: "解消済"
};

// 千葉国道事務所「千葉県内におけるアンダーパス部等の道路冠水注意箇所」（令和8年6月30日更新・95か所）を
// 国土地理院の住所検索で位置に直したもの（2026-09-22）。番地まで分かるものは「住所の代表点」、
// 町名・丁目までのものは「町丁目の代表点」で、実際のアンダーパスから大きくずれることがある。
// 住所の書かれていない15か所（施設名だけのもの）は位置を決められず載せていない：No.22 松戸市 指向アンダーパス／No.23 松戸市 忠仲アンダーパス／No.24 松戸市 新松戸アンダーパス／No.25 松戸市 幸谷アンダーパス(じゃんけん道路)／No.26 松戸市 宮前アンダーパス／No.27 野田市 川間ガード下／No.51 鴨川市 太海地下道／No.64 松戸市 矢切トンネル／No.69 我孫子市 布佐アンダー／No.70 袖ケ浦市 袖ケ浦アンダーパス／No.71 松戸市 新松戸1丁目アンダーパス／No.75 我孫子市 JR常磐線(久寺家ガード)／No.76 市川市 二俣アンダーパス／No.78 松戸市 上矢切トンネル／No.95 流山市 木地区(つくばエクスプレスガード下)
const ROAD_FLOOD_SOURCE_URL = "https://www.ktr.mlit.go.jp/chiba/chiba_index030.html";
// 🚗 アンダーパスの警告（2026-09-24）
// 内閣府の調査では、立退き避難の手段の75.5%が自動車で、台風19号の屋外の死者50名のうち54%が車で移動中だった。
// 2026年8月の千葉豪雨では、水没した車に閉じ込められて3名が亡くなっている。
// ⚠ ここに書いてよいのは出典のある事実だけ。CBIの判断（通れる・危ない等の断定）は足さないこと。
const UNDERPASS_WARNING_HTML = `
  <div class="underpass-warn">
    <strong>大雨のときは近づかないでください。</strong>
    <ul>
      <li>水深60cmになると、車のドアは水圧でほぼ開かなくなります（<a href="https://jaf.or.jp/common/safety-drive/car-learning/user-test/disaster/door" target="_blank" rel="noreferrer">JAFの実験</a>）。水深30cmでも走ったあとに動かなくなることがあります。</li>
      <li>アンダーパスの<strong>排水ポンプは停電で止まります</strong>（2026年8月の千葉市の事故で報じられた点。<a href="https://www.nikkei.com/article/DGXZQOUD151PB0V10C26A8000000/" target="_blank" rel="noreferrer">日本経済新聞</a>）。</li>
    </ul>
  </div>
`;
const roadFloodSites = [
  {
    "id": "road-1",
    "no": 1,
    "city": "習志野市",
    "roadType": "市道",
    "route": "習志野市 市道00-002号線",
    "name": "袖ケ浦1丁目11番地先",
    "lat": 35.67411,
    "lng": 140.016983,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-2",
    "no": 2,
    "city": "習志野市",
    "roadType": "市道",
    "route": "習志野市 市道00-003号線",
    "name": "津田沼3丁目11番地先",
    "lat": 35.685478,
    "lng": 140.026306,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-3",
    "no": 3,
    "city": "習志野市",
    "roadType": "市道",
    "route": "習志野市 市道00-005号線",
    "name": "鷺沼台1丁目1番地先",
    "lat": 35.684303,
    "lng": 140.029343,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-4",
    "no": 4,
    "city": "市原市",
    "roadType": "国道(県管理)",
    "route": "297号",
    "name": "五井(五井アンダーパス)",
    "lat": 35.518326,
    "lng": 140.085892,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-5",
    "no": 5,
    "city": "市原市",
    "roadType": "県道",
    "route": "茂原五井線",
    "name": "廿五里(廿五里アンダーパス)",
    "lat": 35.489525,
    "lng": 140.083405,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-6",
    "no": 6,
    "city": "市原市",
    "roadType": "市道",
    "route": "市原市 10号線",
    "name": "五井中央西3丁目(五井本仲ガード下)",
    "lat": 35.51585,
    "lng": 140.090927,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-7",
    "no": 7,
    "city": "市原市",
    "roadType": "市道",
    "route": "市原市 2084号線",
    "name": "村上(市原ICアンダーパス)",
    "lat": 35.495647,
    "lng": 140.097839,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-8",
    "no": 8,
    "city": "市原市",
    "roadType": "市道",
    "route": "市原市 2110号線",
    "name": "西広(西広アンダーパス)",
    "lat": 35.487316,
    "lng": 140.113419,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-9",
    "no": 9,
    "city": "市原市",
    "roadType": "市道",
    "route": "市原市 3529号線",
    "name": "古市場(古町橋下)",
    "lat": 35.543747,
    "lng": 140.142166,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-10",
    "no": 10,
    "city": "市川市",
    "roadType": "県道",
    "route": "市川松戸線",
    "name": "市川3丁目",
    "lat": 35.735973,
    "lng": 139.903503,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-11",
    "no": 11,
    "city": "市川市",
    "roadType": "市道",
    "route": "市川市 7002号線",
    "name": "原木1丁目(原木地下道)",
    "lat": 35.704967,
    "lng": 139.945709,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-12",
    "no": 12,
    "city": "船橋市",
    "roadType": "県道",
    "route": "長沼船橋線",
    "name": "前原西2丁目",
    "lat": 35.693729,
    "lng": 140.021027,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-13",
    "no": 13,
    "city": "船橋市",
    "roadType": "県道",
    "route": "船橋行徳線",
    "name": "山野町",
    "lat": 35.704445,
    "lng": 139.96257,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-14",
    "no": 14,
    "city": "船橋市",
    "roadType": "県道",
    "route": "松戸原木線",
    "name": "本郷町",
    "lat": 35.707909,
    "lng": 139.952087,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-15",
    "no": 15,
    "city": "船橋市",
    "roadType": "市道",
    "route": "船橋市 14-003号線(都市計画道路3・3・7号)",
    "name": "海神1丁目1番地先(JR総武線下・東武野田線下)",
    "lat": 35.701542,
    "lng": 139.981735,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-16",
    "no": 16,
    "city": "船橋市",
    "roadType": "市道",
    "route": "船橋市 06-029号線",
    "name": "海神6丁目24番地先(JR総武線下)",
    "lat": 35.703087,
    "lng": 139.969666,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-17",
    "no": 17,
    "city": "船橋市",
    "roadType": "市道",
    "route": "船橋市 14-010号線",
    "name": "本町7丁目4番地先(JR総武線下・東武野田線下)",
    "lat": 35.702415,
    "lng": 139.983215,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-18",
    "no": 18,
    "city": "船橋市",
    "roadType": "市道",
    "route": "船橋市 00-033号線",
    "name": "市場1丁目2番地先(JR総武線下)",
    "lat": 35.701248,
    "lng": 139.99353,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-19",
    "no": 19,
    "city": "船橋市",
    "roadType": "市道",
    "route": "船橋市 00-178号線",
    "name": "丸山1丁目1番地先(東武野田線下)",
    "lat": 35.743256,
    "lng": 139.992203,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-20",
    "no": 20,
    "city": "船橋市",
    "roadType": "市道",
    "route": "船橋市 25-013号線",
    "name": "印内2丁目2番地先(JR武蔵野線下)",
    "lat": 35.714359,
    "lng": 139.963196,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-21",
    "no": 21,
    "city": "松戸市",
    "roadType": "県道",
    "route": "松戸鎌ケ谷線",
    "name": "五香(五香立体)",
    "lat": 35.794498,
    "lng": 139.968704,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-28",
    "no": 28,
    "city": "流山市",
    "roadType": "市道",
    "route": "流山市 106号線",
    "name": "南流山1丁目(南流山駅ガード下)",
    "lat": 35.837894,
    "lng": 139.906448,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-29",
    "no": 29,
    "city": "流山市",
    "roadType": "市道",
    "route": "流山市 109号線",
    "name": "南流山4丁目(馬場下ガード)",
    "lat": 35.84087,
    "lng": 139.903397,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-30",
    "no": 30,
    "city": "流山市",
    "roadType": "市道",
    "route": "流山市 114号線",
    "name": "おおたかの森東一丁目(中・駒木線ガード下)",
    "lat": 35.871841,
    "lng": 139.926956,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-31",
    "no": 31,
    "city": "流山市",
    "roadType": "県道",
    "route": "松戸野田線",
    "name": "流山市南",
    "lat": 35.884785,
    "lng": 139.897812,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-32",
    "no": 32,
    "city": "鎌ケ谷市",
    "roadType": "市道",
    "route": "鎌ケ谷市 37号線",
    "name": "丸山1丁目(丸山アンダー)",
    "lat": 35.761906,
    "lng": 140.009598,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-33",
    "no": 33,
    "city": "我孫子市",
    "roadType": "国道(県管理)",
    "route": "356号",
    "name": "本町1丁目(JR常磐線第4浜街道ガード)",
    "lat": 35.87199,
    "lng": 140.007996,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-34",
    "no": 34,
    "city": "我孫子市",
    "roadType": "県道",
    "route": "船橋我孫子線",
    "name": "泉(JR常磐線船取ガード)",
    "lat": 35.870586,
    "lng": 140.031387,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-35",
    "no": 35,
    "city": "我孫子市",
    "roadType": "市道",
    "route": "我孫子市 00-011号線",
    "name": "柴崎台1丁目地先(利根山隧道)",
    "lat": 35.87352,
    "lng": 140.040268,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-36",
    "no": 36,
    "city": "柏市",
    "roadType": "県道",
    "route": "市川柏線",
    "name": "富里(JR常磐線中原ガード)",
    "lat": 35.852676,
    "lng": 139.967514,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-37",
    "no": 37,
    "city": "柏市",
    "roadType": "県道",
    "route": "北柏停車場線",
    "name": "北柏",
    "lat": 35.874477,
    "lng": 139.985413,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-38",
    "no": 38,
    "city": "柏市",
    "roadType": "県道",
    "route": "白井流山線",
    "name": "逆井",
    "lat": 35.815441,
    "lng": 139.982468,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-39",
    "no": 39,
    "city": "印西市",
    "roadType": "市道",
    "route": "印西市 08-014号線",
    "name": "大森4233-10(六軒ガード下)",
    "lat": 35.841385,
    "lng": 140.141281,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-40",
    "no": 40,
    "city": "栄町",
    "roadType": "町道",
    "route": "栄町 21037号線",
    "name": "北781-47地先(国道356号バイパス道路ガード下)",
    "lat": 35.855194,
    "lng": 140.214828,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-41",
    "no": 41,
    "city": "栄町",
    "roadType": "町道",
    "route": "栄町 24063号線",
    "name": "北80-3地先(国道356号バイパス道路ガード下)",
    "lat": 35.856922,
    "lng": 140.20813,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-42",
    "no": 42,
    "city": "栄町",
    "roadType": "町道",
    "route": "栄町 24057号線",
    "name": "北444-4地先(国道356号バイパス道路ガード下)",
    "lat": 35.856319,
    "lng": 140.204941,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-43",
    "no": 43,
    "city": "銚子市",
    "roadType": "国道(県管理)",
    "route": "126号",
    "name": "三軒町(三軒町立体交差)",
    "lat": 35.732517,
    "lng": 140.824585,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-44",
    "no": 44,
    "city": "東金市",
    "roadType": "市道",
    "route": "東金市 5028号線",
    "name": "東金市山田213-2地先",
    "lat": 35.573814,
    "lng": 140.31163,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-45",
    "no": 45,
    "city": "大網白里市",
    "roadType": "県道",
    "route": "山田台大網白里線",
    "name": "大網(アンダーパス)",
    "lat": 35.529552,
    "lng": 140.328415,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-46",
    "no": 46,
    "city": "一宮町",
    "roadType": "町道",
    "route": "一宮町 3154号線",
    "name": "一宮町綱田字麦田37-1(綱田アンダー)",
    "lat": 35.335579,
    "lng": 140.37883,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-47",
    "no": 47,
    "city": "一宮町",
    "roadType": "町道",
    "route": "一宮町 2156号線",
    "name": "一宮町一宮字下村9278(下村アンダー)",
    "lat": 35.3694,
    "lng": 140.380539,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-48",
    "no": 48,
    "city": "白子町",
    "roadType": "町道",
    "route": "白子町 3051号線",
    "name": "白子町古所3290-23地先",
    "lat": 35.449169,
    "lng": 140.40123,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-49",
    "no": 49,
    "city": "いすみ市",
    "roadType": "市道",
    "route": "いすみ市 6129号線",
    "name": "いすみ市岬町椎木地先(椎木JR外房線ガード下)",
    "lat": 35.324001,
    "lng": 140.375092,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-50",
    "no": 50,
    "city": "いすみ市",
    "roadType": "市道",
    "route": "いすみ市 1415号線",
    "name": "いすみ市行川地先(行川いすみ鉄道鉄橋下)",
    "lat": 35.28392,
    "lng": 140.281464,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-52",
    "no": 52,
    "city": "木更津市",
    "roadType": "市道",
    "route": "木更津市 5010号線",
    "name": "牛袋1242番地(アクアライン連絡道下)",
    "lat": 35.410793,
    "lng": 139.958038,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-53",
    "no": 53,
    "city": "木更津市",
    "roadType": "市道",
    "route": "木更津市 112-2号線",
    "name": "牛袋605番地(アクアライン連絡道下)",
    "lat": 35.405525,
    "lng": 139.962219,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-54",
    "no": 54,
    "city": "木更津市",
    "roadType": "市道",
    "route": "木更津市 5109号線",
    "name": "牛袋679番地(アクアライン連絡道下)",
    "lat": 35.401787,
    "lng": 139.960968,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-55",
    "no": 55,
    "city": "木更津市",
    "roadType": "市道",
    "route": "木更津市 5041号線",
    "name": "十日市場45-2番地(アクアライン連絡道下)",
    "lat": 35.400097,
    "lng": 139.966293,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-56",
    "no": 56,
    "city": "君津市",
    "roadType": "県道",
    "route": "加茂木更津線",
    "name": "末吉(小櫃立体地下道)",
    "lat": 35.327866,
    "lng": 140.062119,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-57",
    "no": 57,
    "city": "富津市",
    "roadType": "県道",
    "route": "竹岡インター線",
    "name": "竹岡(竹岡立体地下道)",
    "lat": 35.187023,
    "lng": 139.866516,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-58",
    "no": 58,
    "city": "富津市",
    "roadType": "県道",
    "route": "大貫青堀線",
    "name": "大堀(大堀立体地下道)",
    "lat": 35.337543,
    "lng": 139.854172,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-59",
    "no": 59,
    "city": "袖ケ浦市",
    "roadType": "市道",
    "route": "袖ケ浦市 坂戸川間尻線",
    "name": "坂戸市場2433-4(東京湾アクアライン連絡道ガード下)",
    "lat": 35.413811,
    "lng": 139.952133,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-60",
    "no": 60,
    "city": "袖ケ浦市",
    "roadType": "市道",
    "route": "袖ケ浦市 坂戸市場21号線",
    "name": "神納4189-2(東京湾アクアライン連絡道ガード下)",
    "lat": 35.412895,
    "lng": 139.954254,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-61",
    "no": 61,
    "city": "袖ケ浦市",
    "roadType": "市道",
    "route": "袖ケ浦市 坂戸市場18号線",
    "name": "神納4191-1(東京湾アクアライン連絡道ガード下)",
    "lat": 35.413139,
    "lng": 139.954956,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-62",
    "no": 62,
    "city": "袖ケ浦市",
    "roadType": "市道",
    "route": "袖ケ浦市 坂戸市場23号線",
    "name": "神納4207-4(東京湾アクアライン連絡道ガード下)",
    "lat": 35.41238,
    "lng": 139.956619,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-63",
    "no": 63,
    "city": "成田市",
    "roadType": "国道(国管理)",
    "route": "51号",
    "name": "成田市十余三(十余三トンネル)",
    "lat": 35.804314,
    "lng": 140.380966,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-65",
    "no": 65,
    "city": "四街道市",
    "roadType": "市道",
    "route": "四街道市 四街道鹿渡線",
    "name": "四街道市鹿渡1046-1地先(みのり町アンダーパス)",
    "lat": 35.666164,
    "lng": 140.170547,
    "accuracy": "住所（番地）の代表点",
    "precise": true
  },
  {
    "id": "road-66",
    "no": 66,
    "city": "我孫子市",
    "roadType": "県道",
    "route": "船橋我孫子線",
    "name": "柴崎(天王谷ランプ)",
    "lat": 35.877205,
    "lng": 140.034195,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-67",
    "no": 67,
    "city": "習志野市",
    "roadType": "県道",
    "route": "幕張八千代線",
    "name": "実籾(実籾アンダーパス)",
    "lat": 35.688072,
    "lng": 140.065826,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-68",
    "no": 68,
    "city": "市川市",
    "roadType": "市道",
    "route": "市川市 0131号線",
    "name": "八幡1丁目",
    "lat": 35.720284,
    "lng": 139.932526,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-72",
    "no": 72,
    "city": "市川市",
    "roadType": "国道(国管理)",
    "route": "298号",
    "name": "北国分(小塚山トンネル)",
    "lat": 35.758881,
    "lng": 139.905197,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-73",
    "no": 73,
    "city": "市川市",
    "roadType": "国道(国管理)",
    "route": "298号",
    "name": "菅野(菅野トンネル)",
    "lat": 35.72784,
    "lng": 139.925934,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-74",
    "no": 74,
    "city": "松戸市",
    "roadType": "国道(国管理)",
    "route": "298号(側道)",
    "name": "千葉県松戸市小山",
    "lat": 35.77317,
    "lng": 139.894501,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-77",
    "no": 77,
    "city": "流山市",
    "roadType": "県道",
    "route": "守谷流山線",
    "name": "流山市おおたかの森西4丁目",
    "lat": 35.874409,
    "lng": 139.919556,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-79",
    "no": 79,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 松波新港線",
    "name": "中央区春日1、2丁目(春日地下道)",
    "lat": 35.619396,
    "lng": 140.103928,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-80",
    "no": 80,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 登戸44号線",
    "name": "中央区汐見丘町(商高前地下道)",
    "lat": 35.617069,
    "lng": 140.10582,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-81",
    "no": 81,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 弁天27号線",
    "name": "中央区富士見1丁目(弁天地下道)",
    "lat": 35.612537,
    "lng": 140.117218,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-82",
    "no": 82,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 新町若松町線",
    "name": "中央区新町・富士見1丁目(駅前地下道)",
    "lat": 35.610493,
    "lng": 140.113434,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-83",
    "no": 83,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 寒川町20・千葉寺町70号線",
    "name": "中央区寒川町3丁目(寒川・稲荷地下道)",
    "lat": 35.592529,
    "lng": 140.122787,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-84",
    "no": 84,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 西千葉駅稲荷町線",
    "name": "中央区稲荷町3丁目(末広地下道)",
    "lat": 35.586319,
    "lng": 140.126495,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-85",
    "no": 85,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 蘇我町線",
    "name": "中央区蘇我2、3、4、5丁目(蘇我町線地下道)",
    "lat": 35.571819,
    "lng": 140.131607,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-86",
    "no": 86,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 村田町10号線",
    "name": "中央区村田町(村田町JR内房線地下道)",
    "lat": 35.549427,
    "lng": 140.129715,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-87",
    "no": 87,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 千葉港黒砂台線",
    "name": "中央区新千葉1、2丁目、新町、登戸2丁目",
    "lat": 35.612926,
    "lng": 140.113693,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-88",
    "no": 88,
    "city": "千葉市",
    "roadType": "国道(国管理)",
    "route": "16号",
    "name": "中央区村田町(村田町アンダーパス)",
    "lat": 35.549427,
    "lng": 140.129715,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-89",
    "no": 89,
    "city": "千葉市",
    "roadType": "県道(市管理)",
    "route": "千葉市 千葉鎌ヶ谷松戸線",
    "name": "花見川区幕張町4丁目(幕張昆陽地下道)",
    "lat": 35.667072,
    "lng": 140.057922,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-90",
    "no": 90,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 幕張366号線",
    "name": "花見川区幕張町5丁目(武石地下道)",
    "lat": 35.655067,
    "lng": 140.056351,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-91",
    "no": 91,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 新港穴川線",
    "name": "美浜区幸町2丁目~稲毛区穴川3丁目(新港穴川線地下道)",
    "lat": 35.621826,
    "lng": 140.091583,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-92",
    "no": 92,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 桜木町13号線",
    "name": "若葉区若松町・桜木北1、2丁目(滑橋地下道)",
    "lat": 35.644627,
    "lng": 140.164902,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-93",
    "no": 93,
    "city": "千葉市",
    "roadType": "市道",
    "route": "千葉市 おゆみ野東南部5号線",
    "name": "緑区おゆみ野3丁目・鎌取町(鎌取地下道)",
    "lat": 35.560665,
    "lng": 140.176941,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  },
  {
    "id": "road-94",
    "no": 94,
    "city": "千葉市",
    "roadType": "国道(国管理)",
    "route": "357号(東京湾岸道路)",
    "name": "中央区千葉港~中央区問屋町",
    "lat": 35.606827,
    "lng": 140.106308,
    "accuracy": "町丁目の代表点（数百m〜1km以上ずれることがある）",
    "precise": false
  }
];

const locationAliases = [
  {
    patterns: ["やわたパレット", "八幡パレット"],
    title: "やわたパレット（市原市八幡総合市民センター）",
    query: "千葉県市原市八幡1050-3",
    confidence: 0.94,
    reason: "市原市広報に掲載された正式名称・所在地と『白金通り』の記述が一致",
    sourceUrl: "https://prdurbanosichapp1.blob.core.windows.net/common-article/6973379d8dbe435020068490/2026_2_seikatujouhou_16-17_kouhouichihara_web.pdf"
  }
];

const demoRecords = [
  {
    id: "demo-1",
    title: "道路冠水のSNS候補",
    category: "road_flood",
    locationName: "木下駅北側周辺 サンプル",
    lat: 35.8372,
    lng: 140.1482,
    observedAt: "2026-08-13T08:40",
    sourceType: "sns",
    sourceUrl: "",
    status: "unconfirmed",
    severity: "medium",
    passability: "impassable",
    passabilityMode: "all",
    passabilityCheckedAt: "2026-08-13T08:40",
    roadDirection: "both",
    roadGeometry: [[35.83705, 140.1477], [35.8374, 140.1488]],
    photoStatus: "has-photo",
    photoUrl: "SNS画像URLを庁内台帳へ転記",
    photoPrivacy: "internal",
    assignedTo: "道路管理",
    notes: "デモデータです。実被害ではありません。投稿位置と道路冠水注意箇所の近接を確認する想定。",
    hazardFlags: { flood: false, inland: true, road: true, landslide: false }
  },
  {
    id: "demo-2",
    title: "低地で浸水通報",
    category: "inundation",
    locationName: "発作地区周辺 サンプル",
    lat: 35.8264,
    lng: 140.1584,
    observedAt: "2026-08-13T09:15",
    sourceType: "citizen",
    sourceUrl: "",
    status: "corroborated",
    severity: "high",
    photoStatus: "needs-photo",
    photoUrl: "",
    photoPrivacy: "internal",
    assignedTo: "防災課",
    notes: "デモデータです。複数通報があるが写真未確認、現地確認依頼に回す想定。",
    hazardFlags: { flood: true, inland: true, road: false, landslide: false }
  },
  {
    id: "demo-3",
    title: "ハザード外の冠水候補",
    category: "road_flood",
    locationName: "千葉ニュータウン中央駅南側 サンプル",
    lat: 35.8005,
    lng: 140.1166,
    observedAt: "2026-08-13T10:05",
    sourceType: "web",
    sourceUrl: "",
    status: "unconfirmed",
    severity: "low",
    photoStatus: "needs-photo",
    photoUrl: "",
    photoPrivacy: "internal",
    assignedTo: "確認待ち",
    notes: "デモデータです。ハザード一致が弱い地点を想定外候補として扱う例。",
    hazardFlags: { flood: false, inland: false, road: false, landslide: false }
  }
];

let records = loadRecords();
let searchLog = loadSearchLog();
let selectedId = null;
let clickAddMode = false;
let roadDrawingMode = false;
let roadDrawingPoints = [];
let roadDrawingOriginal = [];
let locationPickRecordId = null;
let locationContactRecordId = null;
let apiResultItems = [];
let collectorLocationCandidate = null;
let recordFormLocationCandidate = null;
let locationSearchContext = { source: "collector", recordId: null, candidates: [] };
let sharedRecordsSyncTimer = null;
let snsMonitorItems = [];
let snsMonitorPayload = null;
let snsMonitorTimer = null;
let officialShelters = [];
let shelterPayload = null;
let shelterTimer = null;
let selectedShelterId = null;

// ============================================================
// 避難所開設の手動入力（市長SNS・公式LINE等の本文貼り付け）
// 公式APIの反映が遅い場合の補完。この端末のLocalStorageにのみ保存し、
// 公式判定（防災速報照合）とはバッジ・出典表示で明確に区別する。
// ============================================================
const SHELTER_MANUAL_KEY = "cbi-disaster-shelter-manual-v1";
let shelterManualOverrides = loadShelterManualOverrides();
let shelterPasteCandidates = [];
let editingManualShelterId = null;  // 手動入力一覧でインライン編集中の施設ID

function loadShelterManualOverrides() {
  try {
    const raw = localStorage.getItem(SHELTER_MANUAL_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveShelterManualOverrides() {
  localStorage.setItem(SHELTER_MANUAL_KEY, JSON.stringify(shelterManualOverrides));
}

// 手動入力を優先した実効開設状態。manual が null なら公式判定のまま
function effectiveShelterOpening(shelter) {
  const manual = normalizeManualEntry(shelterManualOverrides[shelter.id]);
  const official = shelter.openingStatus || "not-announced";
  // 手動入力は「公式の反映が遅いときの補完」なので、市が開設・閉鎖を明示したら公式を優先する。
  // これをしないと、公式発表後も古い手動入力（入力時刻のまま）が表示され続けて情報が古く見える
  if (official !== "not-announced") {
    return { status: official, manual: null, supersededManual: manual };
  }
  // 「１６時、すべての避難所を閉鎖します」のように施設名を挙げない放送は、
  // 公式には施設ごとの判定にならない。放送より前に入力された手動の「開設中」は
  // その時点で無効になったものとして扱う（古い開設中が残り続けるのを防ぐ）。
  const blanket = shelterPayload && shelterPayload.blanketClosure;
  if (blanket && manual && manual.status === "open") {
    const closedAt = Date.parse(String(blanket.publishedAt || "").replace(/-/g, "/"));
    const confirmedAt = Date.parse(manual.confirmedAt || "");
    if (Number.isFinite(closedAt) && (!Number.isFinite(confirmedAt) || confirmedAt < closedAt)) {
      return { status: "closed", manual: null, supersededManual: manual, blanketClosure: blanket };
    }
  }
  return { status: manual ? manual.status : official, manual };
}

// 旧形式（time 1つ）の保存データを openedTime / closedTime 形式へ読み替える
function normalizeManualEntry(manual) {
  if (!manual) return null;
  const legacyTime = manual.time || "";
  return {
    status: manual.status === "closed" ? "closed" : "open",
    openedTime: manual.openedTime !== undefined ? manual.openedTime : (manual.status === "closed" ? "" : legacyTime),
    closedTime: manual.closedTime !== undefined ? manual.closedTime : (manual.status === "closed" ? legacyTime : ""),
    source: manual.source || "",
    confirmedAt: manual.confirmedAt || ""
  };
}

function manualTimeLabel(entry) {
  const parts = [];
  if (entry.openedTime) parts.push(`開設 ${entry.openedTime}`);
  if (entry.closedTime) parts.push(`閉鎖 ${entry.closedTime}`);
  return parts.join(" → ");
}

// 貼り付け本文と避難所名を照合する。
// 「木下小」→「木下小学校」等の略記も拾えるよう、正式名と省略形の両方で探す。
function shelterNameVariants(name) {
  const variants = new Set([name]);
  variants.add(name.replace(/小学校$/, "小"));
  variants.add(name.replace(/中学校$/, "中"));
  variants.add(name.replace(/公民館$/, "公民館"));
  variants.add(name.replace(/^印西市立/, ""));
  return [...variants].filter(v => v.length >= 3);
}

function parseShelterPasteText(text) {
  const normalized = String(text || "").replace(/[　\t]/g, " ");
  if (!normalized.trim()) return [];
  // 文単位に割り、施設名ごとに最寄りの文から開設/閉鎖と時刻を推定する
  const segments = normalized.split(/[。\n！!]/).map(s => s.trim()).filter(Boolean);
  const results = [];
  officialShelters.forEach(shelter => {
    const variants = shelterNameVariants(shelter.name);
    let hit = null;
    for (const segment of segments) {
      const matched = variants.find(v => segment.includes(v));
      if (matched) { hit = { segment, matched }; break; }
    }
    if (!hit) return;
    const closed = /閉鎖|閉所|開設.{0,8}(終了|取りやめ)|受入.{0,6}終了/.test(hit.segment);
    const opened = /開設|開放|受け入れ|受入れ|受入開始/.test(hit.segment);
    const times = [...hit.segment.matchAll(/(\d{1,2})[:時](\d{1,2})?分?/g)]
      .map(m => `${m[1]}:${String(m[2] || "0").padStart(2, "0")}`);
    // 開設と閉鎖が同じ文にある場合は 1つ目=開設時刻、2つ目=閉鎖時刻 とみなす（プレビューで修正可能）
    const openedTime = closed && !opened ? "" : (times[0] || "");
    const closedTime = closed ? (opened ? (times[1] || "") : (times[0] || "")) : "";
    results.push({
      id: shelter.id,
      name: shelter.name,
      status: closed ? "closed" : opened ? "open" : "open",
      ambiguous: !closed && !opened,
      openedTime,
      closedTime,
      segment: hit.segment
    });
  });
  return results;
}

function renderShelterPastePreview() {
  const preview = document.getElementById("shelter-paste-preview");
  const applyButton = document.getElementById("shelter-paste-apply-button");
  if (!shelterPasteCandidates.length) {
    preview.hidden = false;
    preview.innerHTML = '<div class="detail-empty">本文から避難所名を見つけられませんでした。施設名（例: 木下小学校）が含まれているか確認してください。</div>';
    applyButton.disabled = true;
    return;
  }
  preview.hidden = false;
  preview.innerHTML = shelterPasteCandidates.map((item, index) => `
    <div class="shelter-paste-row">
      <label class="toggleRow">
        <input type="checkbox" data-paste-check="${index}" checked>
        <strong>${escapeHtml(item.name)}</strong>
      </label>
      <select data-paste-status="${index}">
        <option value="open" ${item.status === "open" ? "selected" : ""}>開設</option>
        <option value="closed" ${item.status === "closed" ? "selected" : ""}>閉鎖・終了</option>
      </select>
      <input type="text" data-paste-opened="${index}" value="${escapeAttribute(item.openedTime)}" placeholder="開設時刻 例 9:00" size="10">
      <input type="text" data-paste-closed="${index}" value="${escapeAttribute(item.closedTime)}" placeholder="閉鎖時刻 例 17:00" size="10">
      ${item.ambiguous ? '<span class="badge yellow">開設/閉鎖の語が本文になく「開設」と仮定</span>' : ""}
      <div class="shelter-paste-segment">${escapeHtml(truncateText(item.segment, 90))}</div>
    </div>
  `).join("");
  applyButton.disabled = false;
}

function applyShelterPaste() {
  const source = getFormValue("shelter-paste-source") || "その他";
  let applied = 0;
  shelterPasteCandidates.forEach((item, index) => {
    const check = document.querySelector(`[data-paste-check="${index}"]`);
    if (!check || !check.checked) return;
    const status = document.querySelector(`[data-paste-status="${index}"]`)?.value === "closed" ? "closed" : "open";
    const openedTime = String(document.querySelector(`[data-paste-opened="${index}"]`)?.value || "").trim();
    const closedTime = String(document.querySelector(`[data-paste-closed="${index}"]`)?.value || "").trim();
    const previous = normalizeManualEntry(shelterManualOverrides[item.id]);
    shelterManualOverrides[item.id] = {
      status,
      // 閉鎖の更新で開設時刻を空欄のまま反映しても、記録済みの開設時刻は消さない
      openedTime: openedTime || (previous ? previous.openedTime : ""),
      closedTime,
      source,
      confirmedAt: new Date().toISOString()
    };
    applied += 1;
  });
  if (!applied) return;
  saveShelterManualOverrides();
  renderShelters();
  renderShelterManualList();
  shelterPasteCandidates = [];
  document.getElementById("shelter-paste-preview").hidden = true;
  document.getElementById("shelter-paste-apply-button").disabled = true;
  document.getElementById("shelter-paste-text").value = "";
  // 反映結果は一覧の「手動」バッジと右上の件数表示（renderShelterManualList）で確認できる
  document.getElementById("shelter-paste-dialog").close();
}

function renderShelterManualList() {
  const container = document.getElementById("shelter-manual-list");
  const badge = document.getElementById("shelter-manual-count");
  const entries = Object.entries(shelterManualOverrides);
  if (badge) {
    badge.hidden = entries.length === 0;
    badge.textContent = entries.length ? `手動入力 ${entries.length}件` : "";
  }
  if (!container) return;
  if (!entries.length) {
    container.innerHTML = '<div class="detail-empty">手動入力はありません。</div>';
    return;
  }
  container.innerHTML = entries.map(([id, rawManual]) => {
    const manual = normalizeManualEntry(rawManual);
    const shelter = officialShelters.find(item => item.id === id);
    if (editingManualShelterId === id) {
      return `
      <div class="shelter-paste-row">
        <strong>${escapeHtml(shelter?.name || id)}</strong>
        <select data-manual-edit-status="${escapeAttribute(id)}">
          <option value="open" ${manual.status === "open" ? "selected" : ""}>開設</option>
          <option value="closed" ${manual.status === "closed" ? "selected" : ""}>閉鎖・終了</option>
        </select>
        <input type="text" data-manual-edit-opened="${escapeAttribute(id)}" value="${escapeAttribute(manual.openedTime)}" placeholder="開設時刻 例 9:00" size="10">
        <input type="text" data-manual-edit-closed="${escapeAttribute(id)}" value="${escapeAttribute(manual.closedTime)}" placeholder="閉鎖時刻 例 17:00" size="10">
        <button type="button" class="text-button" data-manual-save="${escapeAttribute(id)}">保存</button>
        <button type="button" class="text-button" data-manual-cancel>キャンセル</button>
      </div>`;
    }
    const timeLabel = manualTimeLabel(manual);
    return `
      <div class="shelter-paste-row">
        <strong>${escapeHtml(shelter?.name || id)}</strong>
        <span class="badge ${manual.status === "open" ? "green" : "gray"}">${manual.status === "open" ? "開設" : "閉鎖"}（手動）</span>
        <span>${escapeHtml(timeLabel ? `${timeLabel} ・ ` : "")}${escapeHtml(manual.source || "")} / ${escapeHtml(formatDateTime(toDateTimeLocal(manual.confirmedAt)))}確認</span>
        <button type="button" class="text-button" data-manual-edit="${escapeAttribute(id)}">編集</button>
        <button type="button" class="text-button" data-manual-remove="${escapeAttribute(id)}">解除</button>
      </div>`;
  }).join("");
}

function findManualEditField(kind, id) {
  return [...document.querySelectorAll(`[data-manual-edit-${kind}]`)]
    .find(node => node.getAttribute(`data-manual-edit-${kind}`) === id) || null;
}

function handleShelterManualListClick(event) {
  const editButton = event.target.closest("[data-manual-edit]");
  if (editButton) {
    editingManualShelterId = editButton.dataset.manualEdit;
    renderShelterManualList();
    return;
  }
  if (event.target.closest("[data-manual-cancel]")) {
    editingManualShelterId = null;
    renderShelterManualList();
    return;
  }
  const saveButton = event.target.closest("[data-manual-save]");
  if (saveButton) {
    const id = saveButton.dataset.manualSave;
    const previous = normalizeManualEntry(shelterManualOverrides[id]);
    if (previous) {
      shelterManualOverrides[id] = {
        status: findManualEditField("status", id)?.value === "closed" ? "closed" : "open",
        openedTime: String(findManualEditField("opened", id)?.value || "").trim(),
        closedTime: String(findManualEditField("closed", id)?.value || "").trim(),
        source: previous.source,
        confirmedAt: new Date().toISOString()
      };
      saveShelterManualOverrides();
    }
    editingManualShelterId = null;
    renderShelters();
    renderShelterManualList();
    return;
  }
  const button = event.target.closest("[data-manual-remove]");
  if (!button) return;
  if (editingManualShelterId === button.dataset.manualRemove) editingManualShelterId = null;
  delete shelterManualOverrides[button.dataset.manualRemove];
  saveShelterManualOverrides();
  renderShelters();
  renderShelterManualList();
}
let screenshotState = {
  image: null,
  scale: 1,
  crop: null,
  dragging: false,
  start: null,
  locationCandidate: null,
  relativeTime: null,
  gpsInspectionState: "not-checked",
  autoGpsRecordId: null
};

const map = L.map("map", {
  zoomControl: true,
  preferCanvas: true
}).fitBounds(INZAI_BOUNDS);

// 「範囲外を伏せる」表示モード用の面。ピン（markerPane 600）より上に置いて
// 範囲外のピンもまとめて伏せる。ポップアップ（700）より下なので操作は妨げない。
map.createPane("maskPane");
map.getPane("maskPane").style.zIndex = 640;
map.getPane("maskPane").style.pointerEvents = "none";
// 冠水した道路（みんつく・実績）は事実なので、通れた道（GPS記録）と重なる場所では赤を上に描く
map.createPane("passedRoadsPane");
map.getPane("passedRoadsPane").style.zIndex = 440;
// 堤防の決壊地点と浸水範囲（公式の推定）。面が広いので、市民記録の線（440・450）より下に置く
map.createPane("leveeBreachPane");
map.getPane("leveeBreachPane").style.zIndex = 435;
// CBI の浸水の試算。公式の推定（435）の上・市民記録の線（440）の下。
// 下に置くと 3.0〜3.5m では公式の灰色に隠れて見えなかったので、上に置いて塗りを薄くした（2026-09-23）
map.createPane("leveeSimPane");
map.getPane("leveeSimPane").style.zIndex = 437;
// 決壊地点の✕は試算の面より上（面の下だと押せない）
map.createPane("leveeBreachMarkPane");
map.getPane("leveeBreachMarkPane").style.zIndex = 438;
// 🔥 消防情報（火災・メール配信）。点だけなので冠水の層より上に置く
map.createPane("fireMailPane");
map.getPane("fireMailPane").style.zIndex = 456;
map.createPane("fireHistoryPane");   /* 🗂 消防の履歴（いま続いている🔥より下に置く） */
map.getPane("fireHistoryPane").style.zIndex = 454;
map.createPane("kansuiPane");
map.getPane("kansuiPane").style.zIndex = 450;

// ⚠ この2つの層は SVG で描く（2026-09-21）。地図全体は preferCanvas: true だが、canvas のままだと
// 各 pane の canvas が画面いっぱいに広がり、上にある冠水（450）の canvas が下の「通れた道」（440）の
// クリックを全部吸ってしまう（elementFromPoint で実測。一覧からしかポップアップを開けなかった）。
// SVG なら線のある場所だけがクリックを受け、外れた場所は下の層へ通る。
// 本数が多い「道路の冠水リスク」（22,902本）は canvas のまま＝最下層なので邪魔をしない。
const passedRoadsRenderer = L.svg({ pane: "passedRoadsPane" });
const kansuiRenderer = L.svg({ pane: "kansuiPane" });
// 鉄道の運休・遅れ区間。既定OFFで、ONにした人には冠水の線より上に見せる。
// 専用の面に置かないと、道路の冠水リスク層（同じ面の canvas）がクリックを拾ってしまい
// ポップアップが開かない。
map.createPane("railStatusPane");
map.getPane("railStatusPane").style.zIndex = 460;
map.createPane("roadClosuresPane");
map.getPane("roadClosuresPane").style.zIndex = 462;
// 県の規制状況図から写した規制中の区間。役所の発表の線（462）のすぐ下
map.createPane("prefKiseiPane");
map.getPane("prefKiseiPane").style.zIndex = 461;
// 停電の円（2026-09-22・東電の許可待ち）。冠水の線より上、運休の線と同じ高さ
map.createPane("teidenPane");
map.getPane("teidenPane").style.zIndex = 465;

const baseLayers = {
  pale: L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    attribution: "地理院タイル",
    maxZoom: 18
  }),
  std: L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", {
    attribution: "地理院タイル",
    maxZoom: 18
  }),
  photo: L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg", {
    attribution: "地理院タイル",
    maxZoom: 18
  })
};

const hazardLayers = {
  // 色別標高図。低い土地ほど青〜緑で描かれる。
  // 内水氾濫はハザード想定区域の外でも起きるため（2026年8月の千葉豪雨では
  // 浸水報告の55.7%が想定区域外・ウェザーニューズ社調査）、
  // 「周囲より低い場所」を平面で把握する手掛かりとして重ねられるようにする。
  relief: L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/relief/{z}/{x}/{y}.png", {
    attribution: "地理院タイル（色別標高図）",
    opacity: 0.56,
    maxZoom: 15
  }),
  floodMax: L.tileLayer("https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  floodPlan: L.tileLayer("https://disaportaldata.gsi.go.jp/raster/01_flood_l1_shinsuishin_newlegend_data/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  inland: L.tileLayer("https://disaportaldata.gsi.go.jp/raster/02_naisui_data/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  // 以下3つは 2026-09-09 追加。ハザードマップポータルの全国タイルのうち、
  // 印西市域にデータがあることを実測で確認したもの（z13・市域42区画あたりの存在数）。
  // 浸水継続時間 41/42、家屋倒壊（氾濫流）18/42、家屋倒壊（河岸侵食）11/42。
  // 高潮・津波は 0/42（内陸のため）なので追加していない。
  floodKeizoku: L.tileLayer("https://disaportaldata.gsi.go.jp/raster/01_flood_l2_keizoku_data/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  kaokuHanran: L.tileLayer("https://disaportaldata.gsi.go.jp/raster/01_flood_l2_kaokutoukai_hanran_data/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  kaokuKagan: L.tileLayer("https://disaportaldata.gsi.go.jp/raster/01_flood_l2_kaokutoukai_kagan_data/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  // 国土地理院の治水地形分類図。土地の成り立ち（氾濫平野・後背湿地・旧河道・
  // 自然堤防など）を示した図で、標高だけでは分からない「昔から水が集まってきた土地か」
  // が読み取れる。2026-09-07にみんつくの冠水実績と突き合わせたところ、
  // 現河道・水面 4.35倍、後背湿地 1.62倍、微高地（自然堤防）0.12倍、山地 0.09倍と、
  // 物理的に納得できる並びになった。
  // ただし一級河川沿いが対象で、印西市の冠水報告地点の74.7%は整備範囲の外だった。
  // そのため CBI の推定モデルには組み込まず、参考レイヤーとして重ねるだけにしている。
  landformFc: L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/lcmfc2/{z}/{x}/{y}.png", {
    attribution: '<a href="https://www.gsi.go.jp/bousaichiri/fc_index.html" target="_blank" rel="noreferrer">治水地形分類図（国土地理院）</a>',
    opacity: 0.56,
    maxZoom: 16,
    maxNativeZoom: 16
  })
};

const jshisLayers = {
  jshisPshm: L.tileLayer.wms(String(APP_CONFIG.jshisPshmWmsUrl || "https://www.j-shis.bosai.go.jp/map/wms/pshm/Y2024"), {
    layers: "P-Y2024-MAP-AVR-TTL_MTTL-T30_I55_PS",
    styles: "default",
    format: "image/png",
    transparent: true,
    version: "1.3.0",
    crs: L.CRS.EPSG3857,
    attribution: '<a href="https://www.j-shis.bosai.go.jp/" target="_blank" rel="noreferrer">J-SHIS（防災科研）</a>',
    opacity: 0.56,
    zIndex: 440,
    updateWhenIdle: true
  }),
  jshisGround: L.tileLayer.wms(String(APP_CONFIG.jshisGroundWmsUrl || "https://www.j-shis.bosai.go.jp/map/wms/sstrct/V4"), {
    layers: "Z-V4-JAPAN-AMP-VS400_M250-IDARV2",
    styles: "default",
    format: "image/png",
    transparent: true,
    version: "1.3.0",
    crs: L.CRS.EPSG3857,
    attribution: '<a href="https://www.j-shis.bosai.go.jp/" target="_blank" rel="noreferrer">J-SHIS（防災科研）</a>',
    opacity: 0.56,
    zIndex: 441,
    updateWhenIdle: true
  })
};

const jshisLayerMeta = {
  jshisPshm: { statusId: "jshis-pshm-status", idle: "2024年版・将来予測" },
  jshisGround: { statusId: "jshis-ground-status", idle: "V4・250mメッシュ" }
};

const rainNowcastLayer = L.tileLayer("", {
  attribution: "気象庁 高解像度降水ナウキャスト",
  opacity: 0.62,
  maxNativeZoom: 10,
  maxZoom: 18,
  zIndex: 450,
  updateWhenIdle: true
});
let rainNowcastTime = null;

// キキクル（気象庁 危険度分布）。雨雲レーダーと同じ jmatile 配信で、土砂・浸水・洪水の3要素。
// WOUDIOの観光防災マップ（2026-08-28 参照依頼）が表示していたのも同じデータ。
const KIKIKURU_ELEMENTS = {
  kikikuruLand: { element: "land", label: "土砂キキクル" },
  kikikuruInund: { element: "inund", label: "浸水キキクル" },
  kikikuruFlood: { element: "flood", label: "洪水キキクル" }
};
const kikikuruLayers = {};
Object.keys(KIKIKURU_ELEMENTS).forEach(key => {
  kikikuruLayers[key] = L.tileLayer("", {
    attribution: "気象庁 キキクル（危険度分布）",
    opacity: 0.62,
    maxNativeZoom: 10,
    maxZoom: 18,
    zIndex: 455,
    updateWhenIdle: true
  });
});

async function refreshKikikuru(showLayer) {
  const status = document.getElementById("kikikuru-layer-status");
  try {
    const response = await fetch(`https://www.jma.go.jp/bosai/jmatile/data/risk/targetTimes.json?_=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const times = await response.json();
    const latest = Array.isArray(times)
      ? times.find(item => item?.basetime && item?.validtime && item?.member && item?.elements?.includes("land"))
      : null;
    if (!latest) throw new Error("最新時刻がありません");
    Object.entries(KIKIKURU_ELEMENTS).forEach(([key, def]) => {
      const template = `https://www.jma.go.jp/bosai/jmatile/data/risk/${latest.basetime}/${latest.member}/${latest.validtime}/surf/${def.element}/{z}/{x}/{y}.png`;
      kikikuruLayers[key].setUrl(template, false);
    });
    if (status) {
      status.textContent = `${formatJmaTime(latest.validtime)}時点・5分更新`;
      status.classList.remove("is-error");
    }
    Object.keys(KIKIKURU_ELEMENTS).forEach(key => {
      const enabled = document.querySelector(`[data-overlay="${key}"]`)?.checked;
      if (enabled && !map.hasLayer(kikikuruLayers[key])) kikikuruLayers[key].addTo(map);
    });
  } catch (error) {
    if (status) {
      status.textContent = "取得できません";
      status.classList.add("is-error");
    }
    if (showLayer) {
      appendSystemWorkLog("キキクルレイヤー", "blocked", `気象庁キキクルの最新配信を取得できませんでした: ${error?.message || "不明なエラー"}`, "通信状態と気象庁配信URLを確認する");
    }
  }
}

// ⚠ 2026-09-09 修正：3本とも `_data` 付きのURLで、全タイルが404だった（印西市域42区画すべて）。
// つまりこのレイヤーをONにしても何も表示されていなかった。
// `_data` 付きは都道府県別（.../12/{z}/{x}/{y}.png）の階層で、全国版には `_data` が付かない。
// 修正後の実測（z13・市域42区画）：急傾斜地 42/42、土石流 0/42、地すべり 0/42。
// 土石流・地すべりは印西市に指定区域が存在しないため何も描かれないが、
// 他市へ展開したときにそのまま使えるようレイヤーは残してある（画面側に「印西市には該当なし」と明記）。
const landslideGroup = L.layerGroup([
  L.tileLayer("https://disaportaldata.gsi.go.jp/raster/05_dosekiryukeikaikuiki/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  L.tileLayer("https://disaportaldata.gsi.go.jp/raster/05_kyukeishakeikaikuiki/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  }),
  L.tileLayer("https://disaportaldata.gsi.go.jp/raster/05_jisuberikeikaikuiki/{z}/{x}/{y}.png", {
    attribution: "ハザードマップポータルサイト",
    opacity: 0.56,
    maxZoom: 17
  })
]);

// 「範囲外を伏せる」表示モード（2026-09-09追加）。
// CBI独自シミュレーションは市境ではなく矩形で計算しているため、オレンジの四角が
// 白井市・船橋市まではみ出して「そこまでが対象」と誤読される。
// 世界全体を覆うポリゴンに、見せたい範囲だけ穴を空けて薄い幕をかける。
// 穴あきポリゴンは L.polygon([外周, 穴]) で作れる（SVG の evenodd 塗り）。
const WORLD_RING = [[-89.9, -359.9], [-89.9, 359.9], [89.9, 359.9], [89.9, -359.9]];
// simulation-data/status.json の area.bounding_box と同じ値。変えるときは両方直すこと。
const SIM_BOUNDS = { north: 35.93003327846164, south: 35.64, east: 140.4004115529679, west: 139.98 };
const MASK_STYLE = { stroke: false, fillColor: "#f2f6f8", fillOpacity: 0.86, interactive: false, pane: "maskPane" };
const maskRectLayer = L.polygon([
  WORLD_RING,
  [[SIM_BOUNDS.south, SIM_BOUNDS.west], [SIM_BOUNDS.south, SIM_BOUNDS.east], [SIM_BOUNDS.north, SIM_BOUNDS.east], [SIM_BOUNDS.north, SIM_BOUNDS.west]]
], MASK_STYLE);
// 見せる範囲の輪郭。幕だけだと境目が分かりにくいため細い線を添える
const maskRectOutline = L.rectangle(
  [[SIM_BOUNDS.south, SIM_BOUNDS.west], [SIM_BOUNDS.north, SIM_BOUNDS.east]],
  { color: "#c96321", weight: 1.5, dashArray: "6 4", fill: false, interactive: false, pane: "maskPane" }
);
const maskRectGroup = L.layerGroup([maskRectLayer, maskRectOutline]);
// 市域の幕は境界データの取得後に作る（initBoundary から呼ぶ）
const maskCityGroup = L.layerGroup();
let maskCityReady = false;

function buildCityMask(geojson) {
  const rings = [];
  const walk = value => {
    if (!Array.isArray(value)) return;
    if (value.length && Array.isArray(value[0]) && typeof value[0][0] === "number") {
      rings.push(value.map(p => [p[1], p[0]]));   // [lon,lat] → [lat,lng]
      return;
    }
    value.forEach(walk);
  };
  (geojson.features || [geojson]).forEach(f => walk(f.geometry?.coordinates));
  if (!rings.length) return;
  maskCityGroup.clearLayers();
  maskCityGroup.addLayer(L.polygon([WORLD_RING, ...rings], MASK_STYLE));
  rings.forEach(ring => {
    maskCityGroup.addLayer(L.polyline(ring, { color: "#2365a8", weight: 1.5, fill: false, interactive: false, pane: "maskPane" }));
  });
  maskCityReady = true;
}

const recordLayer = L.layerGroup();
const roadFloodLayer = L.layerGroup();
const roadDrawingLayer = L.layerGroup();
const shelterLayer = L.layerGroup();
// 公式発表タイムライン（initTimeline は起動時に呼ばれるため、宣言は必ずこの位置より前に置く）
let timelinePayload = null;
let timelineTimer = null;
const TIMELINE_TRUST_LABEL = { official: "公式", "semi-official": "準公式", unverified: "未確認" };
const TIMELINE_CHANGE_LABEL = { update: "更新", cancel: "取消・解除" };
const PRESENCE_SESSION_KEY = "cbi-disaster-presence-session-v1";
let presenceTimer = null;
const wellLayer = L.layerGroup();
let officialWells = [];
let wellPayload = null;
const bunkazaiLayer = L.layerGroup();   // 平時参考: 文化財（メタバースと同じ bunkazai.json）
const kominkanLayer = L.layerGroup();   // 平時参考: 公民館・交流館・文化ホール（kominkan.json）
const pastFloodLayer = L.layerGroup();  // 過去の冠水実績（past-flood-points.json・対象日フィルタの対象外）
const boundaryLayer = L.geoJSON(null, {
  style: {
    color: "#2365a8",
    weight: 2,
    fillColor: "#2365a8",
    fillOpacity: 0.05,
    dashArray: "7 5"
  }
});

baseLayers.pale.addTo(map);
// 内水浸水想定は 2026-09-09 の照合で、市の公式内水ハザードマップの代わりにならないと
// 分かったため既定OFFにした（市の想定区域6,537件のうち82.1%はこのタイルが存在しない
// 場所にあり、浸水深1m以上では87%が欠けている）。チェック欄の ⓘ に理由を書いてある。
roadDrawingLayer.addTo(map);
boundaryLayer.addTo(map);
// 最初に出す冠水レイヤーはファイル末尾の initInitialOverlays() で入れる
// （kansuiLayer などの const 宣言がこの行より後ろにあり、ここでは触れないため）

// 対象日はHTMLに固定値を書かず、開いた日（日本時間）を既定にする。
// 2026-09-06 まで value="2026-08-13" が埋め込まれており、市民が開くと8月の日付のまま
// 「本日の発表はありません」と見えていた。過去の記録は日付を選び直せば従来どおり見られる
(function initIncidentDate() {
  const input = document.getElementById("incident-date");
  if (input && !input.value) input.value = todayJst();
  syncTargetDayChip();
})();

// 対象日は「⏱ 期間」の中へ移した（2026-09-28）ので、今日以外を選んでいるときは「本日」ボタンに日付を出して気づけるようにする
function syncTargetDayChip() {
  const chip = document.querySelector('#map-legend [data-when="today"]');
  const value = document.getElementById("incident-date")?.value || "";
  if (!chip) return;
  const other = value && value !== todayJst();
  const [, m, d] = value.split("-");
  chip.textContent = other ? `${Number(m)}/${Number(d)}` : "本日";
  chip.title = other ? `対象日（${value}）の記録だけ濃く太く描いています。今日に戻すには「⏱ 期間」の「別の日を見る」` : "対象日の記録だけ濃く太く描いています";
}

initBoundary();
refreshRainNowcast(false);
refreshWeatherWarnings(false);
refreshEarthquakeSummary(false);
initTimeline();
initQuickNav();
refreshAmedas(false);
refreshRiverLevel(false);
refreshEvacAlert();
refreshRainForecast(false);
renderRoadFloodSites();
initIntegration();
applyTrialRecordFromQuery();
renderAll();
bindEvents();
initSnsMonitor();
initShelters();
initHelpGuide();
initMapLegend();
initRecordRange();
initMapStatusAutoHide();
initPlaceSearch();
initFeedback();
initRecordEvents();
initColorGuide();
initRainPanel();
initHazardCheck();
initModeration();
scheduleMapResize();

function bindEvents() {
  document.getElementById("base-layer-select").addEventListener("change", event => {
    Object.values(baseLayers).forEach(layer => map.removeLayer(layer));
    baseLayers[event.target.value].addTo(map);
  });

  document.querySelectorAll("[data-overlay]").forEach(input => {
    input.addEventListener("change", () => {
      toggleOverlay(input.dataset.overlay, input.checked);
      syncMapLegend();
      syncTogglePresets();
    });
  });

  document.getElementById("hazard-opacity").addEventListener("input", event => {
    const opacity = Number(event.target.value) / 100;
    document.getElementById("hazard-opacity-value").textContent = `${event.target.value}%`;
    Object.values(hazardLayers).forEach(layer => layer.setOpacity(opacity));
    Object.values(jshisLayers).forEach(layer => layer.setOpacity(opacity));
    landslideGroup.eachLayer(layer => layer.setOpacity(opacity));
    rainNowcastLayer.setOpacity(opacity);
  });

  document.getElementById("reset-view-button").addEventListener("click", () => map.fitBounds(INZAI_BOUNDS));
  document.getElementById("incident-date").addEventListener("change", () => {
    selectedId = null;
    syncTargetDayChip();
    renderAll();
    refreshSnsMonitor();
    refreshTimeline(false);
    // 「本日（＝対象日）」の判定が変わるので、冠水の色分けも描き直す
    renderKansuiLayer();
    renderPassedRoadsLayer();
    if (snsRoadsLoaded) renderSnsRoads();
  });
  document.getElementById("timeline-days").addEventListener("change", () => refreshTimeline(false));
  document.getElementById("refresh-timeline-button").addEventListener("click", () => refreshTimeline(true));
  document.getElementById("timeline-list").addEventListener("click", handleTimelineListClick);
  document.getElementById("past-flood-dates")?.addEventListener("change", handlePastFloodDateChange);
  document.getElementById("past-flood-dates")?.addEventListener("click", (e) => { if (e.target.closest("[data-past-flood-all]")) handlePastFloodDateChange(e); });
  document.getElementById("show-all-dates").addEventListener("change", () => {
    selectedId = null;
    renderAll();
  });
  document.getElementById("print-button").addEventListener("click", () => window.print());
  document.getElementById("sns-collector-button").addEventListener("click", openCollectorDialog);
  document.getElementById("help-button").addEventListener("click", openHelpDialog);
  document.getElementById("official-links-button").addEventListener("click", openOfficialLinksDialog);
  document.getElementById("help-start-button").addEventListener("click", startFromHelp);
  document.getElementById("register-social-link-button").addEventListener("click", registerSocialLink);
  document.getElementById("collector-location-search-button").addEventListener("click", () => openLocationSearchDialog({ source: "collector" }));
  document.getElementById("record-location-search-button").addEventListener("click", () => openLocationSearchDialog({ source: "record-form" }));
  document.getElementById("free-location-search-button").addEventListener("click", runFreeLocationSearch);
  document.getElementById("ai-location-search-button").addEventListener("click", runAiLocationSearch);
  document.getElementById("location-candidate-results").addEventListener("click", handleLocationCandidateAction);
  ["location-search-post-text", "location-search-comments", "location-search-hint"].forEach(id => {
    document.getElementById(id).addEventListener("input", updateLocationWebSearchLink);
  });
  document.getElementById("refresh-earthquake-button").addEventListener("click", () => refreshEarthquakeSummary(true));
  document.getElementById("refresh-amedas-button")?.addEventListener("click", () => refreshAmedas(true));
  document.getElementById("refresh-river-button")?.addEventListener("click", () => refreshRiverLevel(true));
  document.getElementById("river-alert")?.addEventListener("click", handleMapAlertClick);
  document.getElementById("refresh-weather-warning-button").addEventListener("click", () => refreshWeatherWarnings(true));
  document.getElementById("refresh-sns-monitor-button").addEventListener("click", () => refreshSnsMonitor());
  document.getElementById("sns-monitor-list").addEventListener("click", handleSnsMonitorAction);
  document.getElementById("sns-manual-register-button").addEventListener("click", registerManualMonitorUrl);
  document.getElementById("refresh-shelters-button").addEventListener("click", () => refreshShelters(true));
  document.getElementById("show-shelter-flood-button").addEventListener("click", showShelterFloodLayers);
  document.getElementById("shelter-hazard-filter").addEventListener("change", renderShelters);
  document.getElementById("shelter-kind-filter").addEventListener("change", renderShelters);
  document.getElementById("shelter-opening-filter").addEventListener("change", renderShelters);
  document.getElementById("shelter-keyword-filter").addEventListener("input", renderShelters);
  document.getElementById("shelter-list").addEventListener("click", handleShelterListClick);
  document.getElementById("shelter-paste-button").addEventListener("click", () => {
    renderShelterManualList();
    document.getElementById("shelter-paste-dialog").showModal();
  });
  document.getElementById("shelter-paste-parse-button").addEventListener("click", () => {
    shelterPasteCandidates = parseShelterPasteText(document.getElementById("shelter-paste-text").value);
    renderShelterPastePreview();
  });
  document.getElementById("shelter-paste-apply-button").addEventListener("click", applyShelterPaste);
  document.getElementById("shelter-manual-list").addEventListener("click", handleShelterManualListClick);
  document.getElementById("shelter-manual-clear-button").addEventListener("click", () => {
    shelterManualOverrides = {};
    saveShelterManualOverrides();
    renderShelters();
    renderShelterManualList();
  });
  document.getElementById("paste-social-link-button").addEventListener("click", pasteSocialLink);
  document.getElementById("collector-post-url").addEventListener("input", syncCollectorPlatformFromUrl);
  // X の投稿URLを直接貼った場合も、本文・時刻・写真を自動で入れる（同じURLは1回だけ）
  let lastFetchedXUrl = "";
  document.getElementById("collector-post-url").addEventListener("input", event => {
    const url = event.target.value.trim();
    if (url === lastFetchedXUrl || !parseXStatusUrl(url)) return;
    lastFetchedXUrl = url;
    fillCollectorFromXUrl(url);
  });
  document.getElementById("collector-platform").addEventListener("change", updateCollectorPlatformHelp);
  document.querySelectorAll('[name="collector-search-mode"]').forEach(input => {
    input.addEventListener("change", updateCollectorPlatformHelp);
  });
  document.getElementById("cancel-location-pick-button").addEventListener("click", cancelLocationPick);
  document.getElementById("ask-comment-button").addEventListener("click", () => beginLocationContact("comment"));
  document.getElementById("ask-dm-button").addEventListener("click", () => beginLocationContact("dm"));
  document.getElementById("add-point-button").addEventListener("click", () => openRecordDialog());
  document.getElementById("add-road-status-button").addEventListener("click", openRoadStatusDialog);
  document.getElementById("record-road-draw-button").addEventListener("click", startRoadSectionSelection);
  document.getElementById("record-road-clear-button").addEventListener("click", clearRoadSection);
  document.getElementById("record-passability").addEventListener("change", updateRoadColorPreview);
  document.getElementById("road-draw-undo-button").addEventListener("click", undoRoadSectionPoint);
  document.getElementById("road-draw-cancel-button").addEventListener("click", cancelRoadSectionSelection);
  document.getElementById("road-draw-finish-button").addEventListener("click", finishRoadSectionSelection);
  document.getElementById("map-click-button").addEventListener("click", toggleClickAddMode);
  document.getElementById("screenshot-button").addEventListener("click", openScreenshotDialog);
  document.getElementById("use-map-center-button").addEventListener("click", useMapCenter);
  document.getElementById("record-form").addEventListener("submit", saveRecordFromForm);
  document.getElementById("delete-record-button").addEventListener("click", deleteCurrentRecord);
  document.getElementById("import-button").addEventListener("click", () => document.getElementById("import-dialog").showModal());
  document.getElementById("import-form").addEventListener("submit", importCsv);
  document.getElementById("copy-template-button").addEventListener("click", copyCsvTemplate);
  document.getElementById("screenshot-file").addEventListener("change", loadScreenshotFile);
  document.getElementById("capture-screen-button").addEventListener("click", captureScreen);
  document.getElementById("screenshot-form").addEventListener("submit", saveScreenshotEvidence);
  document.getElementById("reset-crop-button").addEventListener("click", resetCrop);
  document.getElementById("download-crop-button").addEventListener("click", downloadCrop);
  document.getElementById("clear-screenshot-button").addEventListener("click", clearScreenshot);
  document.getElementById("run-ocr-button").addEventListener("click", runEvidenceOcr);
  document.getElementById("screenshot-dialog").addEventListener("paste", handleScreenshotPaste);
  bindScreenshotDropZone();
  document.getElementById("open-social-search-button").addEventListener("click", openSocialSearch);
  document.getElementById("to-screenshot-button").addEventListener("click", collectorToScreenshot);
  document.getElementById("api-search-button").addEventListener("click", searchViaBridge);
  document.getElementById("parse-sns-json-button").addEventListener("click", parseSnsJsonInput);
  document.getElementById("api-results").addEventListener("click", handleApiResultAction);
  document.getElementById("clear-search-log-button").addEventListener("click", clearSearchLog);
  document.querySelectorAll("[data-query]").forEach(button => {
    button.addEventListener("click", () => setFormValue("collector-query", button.dataset.query));
  });
  ["record-title", "record-location", "record-lat", "record-lng", "record-observed-at", "record-source-url"].forEach(id => {
    document.getElementById(id).addEventListener("input", renderRecordDuplicateWarning);
  });
  ["evidence-platform", "evidence-query", "evidence-url", "evidence-observed-at", "evidence-ocr-text"].forEach(id => {
    document.getElementById(id).addEventListener("input", renderEvidenceDuplicateWarning);
  });
  bindCropCanvas();
  document.getElementById("export-csv-button").addEventListener("click", exportCsv);
  document.getElementById("export-geojson-button").addEventListener("click", exportGeoJson);
  document.getElementById("load-demo-button").addEventListener("click", loadDemoRecords);
  document.getElementById("clear-filters-button").addEventListener("click", clearFilters);
  document.getElementById("keyword-filter").addEventListener("input", renderAll);
  document.getElementById("photo-filter").addEventListener("change", renderAll);
  document.getElementById("passability-filter").addEventListener("change", renderAll);
  document.querySelectorAll("[data-status]").forEach(input => input.addEventListener("change", renderAll));
  document.querySelectorAll("[data-close-dialog]").forEach(button => {
    button.addEventListener("click", () => button.closest("dialog").close());
  });

  // 大量データのレイヤー（土砂災害区域）は表示範囲が変わるたびに描き直す
  map.on("moveend", refreshVisibleOpenDataLayers);
  map.on("zoomend", refreshVisibleOpenDataLayers);
  map.on("click", event => {
    if (citizenRoadDraft.active) {
      // 点や「＋」を触った直後の地図クリック（ドラッグ終わりの取りこぼし）は点を足さない
      if (Date.now() - citizenRoadHandleTouchedAt < 400) return;
      addCitizenRoadPoint(event.latlng);
      return;
    }
    if (roadDrawingMode) {
      addRoadSectionPoint(event.latlng);
      return;
    }
    if (locationPickRecordId) {
      completeLocationPick(event.latlng);
      return;
    }
    if (!clickAddMode) {
      // iPhone では線そのもののタップが届かないことがあるので、近くの記録の線を探して詳細を開く
      if (!event.originalEvent?.target?.closest?.("path.leaflet-interactive")) openNearestRecordPopup(event); // 下の canvas にも leaflet-interactive が付くので path に限る
      return;
    }
    openRecordDialog({ lat: event.latlng.lat, lng: event.latlng.lng });
  });

  window.addEventListener("resize", scheduleMapResize);
  window.addEventListener("orientationchange", scheduleMapResize);
}

// タップした位置から一定の画面距離（指の太さ程度）にある、通れた道・通れない道・冠水の線／印を探し、いちばん近いものの詳細を開く
const NEAREST_RECORD_TAP_PX = 22;
function openNearestRecordPopup(event) {
  const tap = event.layerPoint;
  if (!tap) return;
  let best = null;
  const consider = layer => {
    if (!layer?.getPopup?.()) return;
    let d = Infinity;
    if (layer.getLatLngs) {
      const pts = layer.getLatLngs().flat(Infinity).map(ll => map.latLngToLayerPoint(ll));
      if (pts.length === 1) d = tap.distanceTo(pts[0]);
      for (let i = 1; i < pts.length; i++) d = Math.min(d, L.LineUtil.pointToSegmentDistance(tap, pts[i - 1], pts[i]));
    } else if (layer.getLatLng) {
      d = tap.distanceTo(map.latLngToLayerPoint(layer.getLatLng()));
    }
    if (d <= NEAREST_RECORD_TAP_PX && (!best || d < best.d)) best = { layer, d };
  };
  [passedRoadsLayer, kansuiLayer].forEach(group => { if (map.hasLayer(group)) group.eachLayer(consider); });
  if (best) best.layer.openPopup(best.layer.getLatLngs ? event.latlng : undefined);
}

// 地図の上の細い帯（#map-status）は、知らせることが無いときも「公開レイヤー接続済み・確認日…」を出し続けていて
// 地図が見にくかった（2026-09-23 事業主指摘）。待機中の文のときは隠し、意味のある知らせが入ったら出す。
// 鉄道・バスの運休など、ほかの処理がこの帯に書き込むところは触っていない
function initMapStatusAutoHide() {
  const node = document.getElementById("map-status");
  if (!node || typeof MutationObserver !== "function") return;
  const apply = () => {
    const idle = /^(公開レイヤー接続済み|地図を読み込み中)/.test((node.textContent || "").trim());
    node.classList.toggle("is-idle", idle);
    if (typeof placeRiverAlert === "function") placeRiverAlert();
  };
  new MutationObserver(apply).observe(node, { childList: true, characterData: true, subtree: true });
  apply();
}

function scheduleMapResize() {
  requestAnimationFrame(() => map.invalidateSize({ animate: false, pan: false }));
  setTimeout(() => map.invalidateSize({ animate: false, pan: false }), 240);
}

function initIntegration() {
  const homeLink = document.querySelector(".cbi-home-link");
  if (homeLink && APP_CONFIG.cbiHomeUrl) homeLink.href = APP_CONFIG.cbiHomeUrl;
  if (new URLSearchParams(window.location.search).get("embed") === "1") {
    document.body.classList.add("embed-mode");
  }
  if (PUBLIC_VIEW) {
    document.body.classList.add("public-view");
    document.getElementById("operation-banner-title").textContent = "一般公開用の参考表示";
    document.getElementById("operation-banner-text").textContent = "公開承認済みの参考情報だけを表示します。救助・事件・事故は119・110へ通報し、公式情報を優先してください。";
    applyPublicViewControls();
  }
  initLayerTips();
  initPresets();
  initPassedRoadRecorder();
  initOperatorTools();

  const endpoint = String(APP_CONFIG.snsSearchEndpoint || "").trim();
  const monitorEndpoint = String(APP_CONFIG.snsMonitorEndpoint || "").trim();
  const apiStatus = document.getElementById("api-status");
  const apiButton = document.getElementById("api-search-button");
  const apiNote = document.getElementById("collector-api-note");
  if (endpoint) {
    apiStatus.textContent = "SNS API接続設定済み";
    apiStatus.classList.add("is-connected");
    apiButton.disabled = false;
    apiNote.textContent = "CBI連携APIを通じて検索します。Metaのアクセストークンはこの画面には保存しません。";
  } else {
    apiStatus.textContent = monitorEndpoint ? "SNS自動巡回接続" : "試作・端末内保存";
    if (monitorEndpoint) apiStatus.classList.add("is-connected");
    apiButton.disabled = true;
    apiButton.title = "config.js にCBI連携APIを設定すると利用できます";
    apiNote.textContent = "現在は検索画面・スクショ・JSON取込を利用できます。公式API接続時は config.js の snsSearchEndpoint にCBI側の連携先を設定します。";
  }

  const locationAiEndpoint = String(APP_CONFIG.locationAiEndpoint || "").trim();
  const aiButton = document.getElementById("ai-location-search-button");
  if (locationAiEndpoint) {
    aiButton.disabled = false;
    aiButton.title = "CBI側のAI連携先で候補を補完します";
  } else {
    aiButton.disabled = true;
    aiButton.title = "CBI側のAI連携先を設定すると利用できます";
  }

  const operatorEndpoint = String(APP_CONFIG.operatorSessionEndpoint || "").trim();
  const operatorStatus = document.getElementById("operator-status");
  if (operatorEndpoint) {
    operatorStatus.textContent = "利用資格を確認中";
    initOperatorSession(operatorEndpoint);
  } else {
    operatorStatus.textContent = "試作利用";
  }

  window.CBIDisasterMap = {
    version: APP_CONFIG.appVersion || "",
    getRecords: () => records.map(withoutLargeImage),
    getSearchLog: () => searchLog.map(item => ({ ...item })),
    importSnsPayload: (payload, platform = "web") => consumeSnsPayload(payload, platform, "host")
  };
}

function initSnsMonitor() {
  const endpoint = String(APP_CONFIG.snsMonitorEndpoint || "").trim();
  const panel = document.getElementById("sns-monitor-panel");
  if (!endpoint) {
    panel.hidden = true;
    return;
  }
  refreshSnsMonitor();
  clearInterval(snsMonitorTimer);
  snsMonitorTimer = cidaoPollInterval(() => refreshSnsMonitor(true), 5 * 60 * 1000);
}

// 巡回そのものは CiDAO の pg_cron が合言葉付きで起動する（2026-11-06 から一般の POST は 401）。
// 地図からは巡回結果を読み直すだけにする（2026-11-25「SNS巡回エラー出ています」）
async function refreshSnsMonitor(quiet = false) {
  const endpoint = String(APP_CONFIG.snsMonitorEndpoint || "").trim();
  if (!endpoint) return;
  const button = document.getElementById("refresh-sns-monitor-button");
  const status = document.getElementById("sns-monitor-status");
  if (!quiet) {
    button.disabled = true;
    status.classList.remove("is-error");
    status.textContent = "巡回結果を読み込んでいます...";
  }
  try {
    const date = getFormValue("incident-date");
    const response = await fetch(`${endpoint}?date=${encodeURIComponent(date)}`, {
      headers: { Accept: "application/json" },
      cache: "no-store"
    });
    if (!response.ok) throw new Error(`新着API HTTP ${response.status}`);
    const payload = await response.json();
    snsMonitorItems = (Array.isArray(payload.items) ? payload.items : [])
      .map(item => normalizeSnsItem(item, item.platform || "web"))
      .filter(Boolean);
    snsMonitorPayload = payload;
    renderSnsMonitor(payload);
  } catch (error) {
    status.classList.add("is-error");
    status.textContent = `SNS巡回結果を取得できませんでした（${error?.message || "接続エラー"}）。`;
    appendSystemWorkLog("SNS自動巡回", "blocked", status.textContent, "CIDAO巡回API、DBマイグレーション、SNS認証状態を確認する");
  } finally {
    button.disabled = false;
  }
}

function renderSnsMonitor(payload) {
  const status = document.getElementById("sns-monitor-status");
  const list = document.getElementById("sns-monitor-list");
  const count = document.getElementById("sns-monitor-new-count");
  const lastRunAt = payload?.lastRun?.finished_at || payload?.lastRun?.started_at || "";
  const lastRunStatus = payload?.lastRun?.status || "waiting";
  status.classList.toggle("is-error", lastRunStatus === "failed");
  status.textContent = lastRunAt
    ? `${formatDateTime(toDateTimeLocal(lastRunAt))} 巡回 / ${snsMonitorItems.length}件（${getFormValue("incident-date")}）`
    : "初回巡回を待っています。";

  const unregisteredCount = snsMonitorItems.filter(item => !findExactDuplicate(item)).length;
  count.textContent = String(unregisteredCount);
  count.hidden = unregisteredCount === 0;
  renderSnsPlatformStatus(payload?.platforms || []);
  renderSnsMonitorRules(payload?.rules || []);

  if (!snsMonitorItems.length) {
    list.innerHTML = '<div class="detail-empty">対象日の新着候補はありません。</div>';
    return;
  }
  // 市長・市公式の発信は災害時に最優先で確認したいので先頭へ並べ替える
  const ordered = snsMonitorItems
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (b.item.priorityLabel ? 1 : 0) - (a.item.priorityLabel ? 1 : 0));
  list.innerHTML = ordered.map(({ item, index }) => {
    const duplicate = findExactDuplicate(item);
    const platform = platformLabels[item.platform] || item.platform;
    return `
      <article class="sns-monitor-item ${duplicate ? "is-registered" : ""} ${item.priorityLabel ? "is-priority" : ""}">
        <a class="sns-monitor-link" href="${escapeAttribute(item.permalink)}" target="_blank" rel="noreferrer">
          <div class="sns-monitor-meta">
            <span class="sns-monitor-platform">${escapeHtml(platform)}</span>
            ${item.priorityLabel ? `<span class="sns-monitor-priority">${escapeHtml(item.priorityLabel)}</span>` : ""}
            <span>${escapeHtml(item.username ? `@${item.username}` : "投稿者不明")}</span>
            <span>${escapeHtml(formatDateTime(toDateTimeLocal(item.timestamp)))}</span>
          </div>
          <p class="sns-monitor-text">${escapeHtml(truncateText(item.text || "本文を取得できない投稿", 120))}</p>
          ${item.mediaUrl ? `<img class="sns-monitor-thumb" src="${escapeAttribute(item.mediaUrl)}" alt="${escapeAttribute(`${platform}投稿の写真`)}" loading="lazy" referrerpolicy="no-referrer">` : ""}
        </a>
        <div class="sns-monitor-actions">
          <button class="tool-button ${duplicate ? "" : "primary"}" type="button" data-monitor-index="${index}" ${duplicate ? "disabled" : ""}>${duplicate ? "登録済" : "未確認候補へ"}</button>
        </div>
      </article>`;
  }).join("");
}

function renderSnsPlatformStatus(platforms) {
  const node = document.getElementById("sns-platform-status");
  const expected = ["threads", "instagram", "bluesky"];
  const byPlatform = new Map(platforms.map(item => [item.platform, item]));
  node.innerHTML = expected.map(platform => {
    const item = byPlatform.get(platform);
    const label = platformLabels[platform] || (platform === "bluesky" ? "Bluesky" : platform);
    const state = !item ? "waiting" : item.status;
    const className = state === "success" ? "is-active" : state === "failed" ? "is-error" : "";
    const stateLabel = state === "success" ? "巡回中" : state === "failed" ? "要確認" : "待機";
    const title = item?.message ? ` title="${escapeAttribute(item.message)}"` : "";
    return `<span class="platform-state ${className}"${title}>${escapeHtml(label)} ${stateLabel}</span>`;
  }).join("");
}

function handleSnsMonitorAction(event) {
  const button = event.target.closest("[data-monitor-index]");
  if (!button) return;
  const item = snsMonitorItems[Number(button.dataset.monitorIndex)];
  if (!item) return;
  addApiResultAsRecord(item, { keepOpen: true, query: item.query || "SNS自動巡回" });
  renderSnsMonitor(snsMonitorPayload || {});
}

function renderSnsMonitorRules(rules) {
  const node = document.getElementById("sns-monitor-rules");
  const links = document.getElementById("sns-manual-search-links");
  const activeRules = (Array.isArray(rules) ? rules : []).filter(rule => rule.enabled && rule.query);
  if (!activeRules.length) {
    node.innerHTML = '<span class="detail-empty">有効な検索語はありません。</span>';
  } else {
    const grouped = new Map();
    activeRules.forEach(rule => {
      if (!grouped.has(rule.platform)) grouped.set(rule.platform, []);
      grouped.get(rule.platform).push(rule.query);
    });
    node.innerHTML = Array.from(grouped.entries()).map(([platform, queries]) => `
      <div><strong>${escapeHtml(platformLabels[platform] || platform)}</strong><span>${queries.map(escapeHtml).join(" / ")}</span></div>
    `).join("");
  }

  const manualRules = activeRules.slice(0, 9).map(rule => ({ ...rule }));
  const fallbackQuery = activeRules[0]?.query || "印西市 災害";
  manualRules.push({ platform: "facebook", query: fallbackQuery });
  links.innerHTML = manualRules.map(rule => `
    <a class="manual-search-link" href="${escapeAttribute(buildSocialSearchUrl(rule.platform, rule.query))}" target="_blank" rel="noopener noreferrer">
      ${escapeHtml(platformLabels[rule.platform] || rule.platform)}: ${escapeHtml(rule.query)}
    </a>
  `).join("");
}

function registerManualMonitorUrl() {
  const input = document.getElementById("sns-manual-post-url");
  const url = input.value.trim();
  if (!isHttpUrl(url)) {
    alert("見つけたSNS投稿のURLを入力してください。");
    input.focus();
    return;
  }
  openCollectorDialog();
  setFormValue("collector-post-url", url);
  syncCollectorPlatformFromUrl();
  const platform = detectPlatformFromUrl(url);
  const firstQuery = (snsMonitorPayload?.rules || []).find(rule => rule.enabled && (!platform || rule.platform === platform))?.query;
  if (firstQuery) setFormValue("collector-query", firstQuery);
  document.getElementById("collector-link-status").textContent = "手動巡回で見つけたURLを設定しました。分かる範囲で本文・時刻・場所を補ってください。";
  fillCollectorFromXUrl(url);
}

// ============================================================
// X（旧Twitter）の投稿URLを貼ると、本文・投稿時刻・写真を自動で入れる（2026-09-21）
// X の検索APIは有料だが、投稿1件の中身は fxtwitter（api.fxtwitter.com）が無料・認証なしで返す。
// CORS が「*」なのでブラウザから直接呼べる（サーバー・課金なし）。公開投稿のみ。
// 取得できなくても手入力はそのまま続けられる（失敗は状態文に出すだけ）。
// ============================================================
function parseXStatusUrl(url) {
  const match = String(url || "").match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,25})/i);
  return match ? { user: match[1], id: match[2] } : null;
}

async function fillCollectorFromXUrl(url) {
  const parsed = parseXStatusUrl(url);
  if (!parsed) return;
  const status = document.getElementById("collector-link-status");
  status.textContent = "X の投稿から本文・時刻・写真を読み込んでいます…";
  try {
    const response = await fetch(`https://api.fxtwitter.com/${parsed.user}/status/${parsed.id}`, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const tweet = payload.tweet;
    if (!tweet) throw new Error("投稿が見つかりません（非公開・削除の可能性）");
    const text = String(tweet.text || "").trim();
    const photos = ((tweet.media && tweet.media.photos) || []).map(photo => photo.url).filter(Boolean);
    // 投稿時刻は既存の読み取り（parseCollectorPostTime）が受け付ける「YYYY/MM/DD HH:MM」で入れる
    const created = new Date((tweet.created_timestamp ? tweet.created_timestamp * 1000 : Date.parse(tweet.created_at)));
    if (Number.isFinite(created.getTime()) && !getFormValue("collector-post-time")) {
      const local = toLocalInputValue(created.getTime()).replace("T", " ").replace(/-/g, "/");
      setFormValue("collector-post-time", local);
    }
    if (text && !getFormValue("collector-post-text")) setFormValue("collector-post-text", text);
    const platform = document.getElementById("collector-platform");
    if (platform && [...platform.options].some(option => option.value === "x")) platform.value = "x";
    // 写真は位置の手がかりとして状態文に並べる（地図に自動では載せない）
    const author = tweet.author ? `${tweet.author.name}（@${tweet.author.screen_name}）` : `@${parsed.user}`;
    status.innerHTML = `X の投稿を読み込みました：${escapeHtml(author)}。本文と投稿時刻を入れました。` +
      (photos.length ? ` 写真 ${photos.length}枚：` + photos.map((src, i) => `<a href="${escapeAttribute(src)}" target="_blank" rel="noreferrer">写真${i + 1}</a>`).join("・") : "") +
      `<br><strong>場所は自動では決めません。</strong>本文の地名から「場所を探す」で確認してから保存してください。`;
    // 本文に地名があれば候補を1つ示すところまで進める（地図への確定は人がする）
    if (text) {
      const candidateStatus = document.getElementById("collector-location-candidate-status");
      suggestLocationFromOcr(text).then(candidate => {
        const name = candidate && (candidate.label || candidate.name || candidate.title || candidate.query);
        if (!name) return;
        if (!getFormValue("collector-location-note")) setFormValue("collector-location-note", name);
        if (candidateStatus) candidateStatus.textContent = `本文から場所の候補：${name}${candidate.outsideInzai ? "（印西市外）" : ""}。「場所を探す」で地図上の位置を確かめてください。`;
      }).catch(() => {});
    }
  } catch (error) {
    status.textContent = `X の投稿を自動で読み込めませんでした（${error?.message || "接続エラー"}）。本文・時刻は手で入れてください。`;
  }
}

function initShelters() {
  const endpoint = String(APP_CONFIG.shelterEndpoint || "").trim();
  if (!endpoint) {
    document.getElementById("shelter-summary").textContent = "避難所APIが未設定です。";
    return;
  }
  refreshShelters(false);
  clearInterval(shelterTimer);
  shelterTimer = cidaoPollInterval(() => refreshShelters(false, true), 5 * 60 * 1000);
  // 災害用井戸は静的データのため初回のみ取得する
  refreshWells();
  initPresence();
}

let shelterFallbackLoaded = null; // 静的フォールバックのキャッシュ

// 公式の避難所APIが取得できないときの予備表示。
// 載せるのは施設マスター（名前・住所・座標・対応災害）だけ。
// 開設状況は絶対に載せない: 全施設 not-announced とし、
// 手動入力（shelterManualOverrides）があれば通常どおり優先される。
async function loadShelterStaticFallback() {
  const url = String(APP_CONFIG.shelterStaticFallbackUrl || "").trim();
  if (!url) return false;
  if (!shelterFallbackLoaded) {
    shelterFallbackLoaded = (async () => {
      const response = await fetch(url, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`静的避難所 HTTP ${response.status}`);
      return response.json();
    })();
  }
  const data = await shelterFallbackLoaded;
  const shelters = Array.isArray(data.shelters) ? data.shelters.filter(shelter => (
    Number.isFinite(Number(shelter.latitude)) && Number.isFinite(Number(shelter.longitude))
  )) : [];
  if (!shelters.length) return false;
  // 開設状況らしきものが混ざっていても、予備表示では使わない
  officialShelters = shelters.map(shelter => ({
    ...shelter, openingStatus: "not-announced", openingEvidence: null
  }));
  const asOf = data.generatedAt ? formatDateTime(toDateTimeLocal(data.generatedAt)) : "";
  shelterPayload = {
    fetchedAt: data.generatedAt || null,
    stale: false,
    fallback: true,
    openingInformation: `⚠ 公式の避難所情報を取得できないため、${asOf ? `${asOf}時点の` : ""}避難所一覧（予備）を表示しています。開設状況は未確認です。必ず市の発表でご確認ください。`
  };
  renderShelters();
  renderShelterManualList();
  return true;
}

async function refreshShelters(showStatus = false, quiet = false) {
  const endpoint = String(APP_CONFIG.shelterEndpoint || "").trim();
  if (!endpoint) return;
  const button = document.getElementById("refresh-shelters-button");
  const summary = document.getElementById("shelter-summary");
  if (!quiet) {
    button.disabled = true;
    if (showStatus) summary.textContent = "印西市の公式避難所・防災速報を更新中です。";
  }
  try {
    const response = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) throw new Error(`避難所API HTTP ${response.status}`);
    const payload = await response.json();
    officialShelters = Array.isArray(payload.shelters) ? payload.shelters.filter(shelter => (
      Number.isFinite(Number(shelter.latitude)) && Number.isFinite(Number(shelter.longitude))
    )) : [];
    shelterPayload = payload;
    renderShelters();
    renderShelterManualList();
  } catch (error) {
    // 公式APIが落ちている間も「避難所ゼロ」にはしない。
    // 静的な施設一覧（開設状況なし）へ切り替え、予備表示であることを必ず明示する。
    const fellBack = await loadShelterStaticFallback().catch(() => false);
    if (!fellBack) {
      summary.classList.add("is-error");
      summary.textContent = `避難所情報を取得できませんでした（${error?.message || "接続エラー"}）。`;
    }
  } finally {
    button.disabled = false;
    renderStatusStrip();   // 状況の帯の避難所（開設中n／開設状況は取得できません）。成功・予備表示・失敗のどれでも更新
  }
}

// 印西市公式オープンデータの災害用井戸（断水時の生活用水）。
// 飲用可否は公表されていないため、ポップアップでも必ずその旨を表示する。
async function refreshWells(showStatus = false) {
  const endpoint = String(APP_CONFIG.wellEndpoint || "").trim();
  if (!endpoint) return;
  try {
    const response = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) throw new Error(`災害用井戸API HTTP ${response.status}`);
    const payload = await response.json();
    officialWells = Array.isArray(payload.wells) ? payload.wells.filter(well => (
      Number.isFinite(Number(well.latitude)) && Number.isFinite(Number(well.longitude))
    )) : [];
    wellPayload = payload;
    renderWells();
  } catch (error) {
    if (showStatus) {
      document.getElementById("map-status").textContent = `災害用井戸を取得できませんでした（${error?.message || "接続エラー"}）。`;
    }
  }
}

function renderWells() {
  wellLayer.clearLayers();
  const note = wellPayload?.usageNote || "飲用の可否は公表されていません。";
  officialWells.forEach(well => {
    const marker = L.marker([Number(well.latitude), Number(well.longitude)], {
      icon: L.divIcon({
        className: "",
        html: `<div class="well-marker" aria-label="${escapeAttribute(well.name)}"><span>井</span></div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      })
    });
    marker.bindPopup(`
      <div class="popup-title">${escapeHtml(well.name)}</div>
      <div class="shelter-popup-badges"><span class="badge blue">災害用井戸</span></div>
      ${well.address ? `<div>${escapeHtml(well.address)}</div>` : ""}
      <div class="popup-contact-note">${escapeHtml(note)}</div>
      <a href="https://www2.wagmap.jp/inzai/OpenData" target="_blank" rel="noreferrer">出典: 印西市わが街ガイド オープンデータ（CC BY 2.1 JP）</a>
    `);
    wellLayer.addLayer(marker);
  });
}

// いまMAPを開いている人数（在席確認）。メタバースと同じCiDAOのpresence APIを使い、
// mode="disaster-map" で3Dワールド側と区別して数える。
// 送るのは端末で生成した乱数のセッションIDのみ（個人情報は送らない）。
function presenceSessionId() {
  let id = localStorage.getItem(PRESENCE_SESSION_KEY);
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = `dm-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`.slice(0, 40);
    localStorage.setItem(PRESENCE_SESSION_KEY, id);
  }
  return id;
}

function renderPresence(count, todayCount) {
  const chip = document.getElementById("presence-chip");
  if (!chip) return;
  if (typeof count !== "number") {
    chip.textContent = "👥 人数未取得";
    chip.classList.remove("is-active");
    return;
  }
  // 今この瞬間の人数に加えて、本日このMAPを見た延べ人数（重複なし）も出す。
  // 災害時にどれだけ届いているかを運営が画面上で確認できるようにするため
  const today = Number.isFinite(todayCount) ? `・本日 ${todayCount}人` : "";
  chip.textContent = `👥 いま ${count}人が閲覧中${today}`;
  chip.classList.toggle("is-active", count > 1);
}

async function sendPresence() {
  const endpoint = String(APP_CONFIG.presenceEndpoint || "").trim();
  if (!endpoint) return;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: presenceSessionId(), mode: "disaster-map" })
    });
    if (!response.ok) throw new Error(`presence HTTP ${response.status}`);
    const payload = await response.json();
    renderPresence(Number(payload.disasterMap ?? payload.total ?? 0), Number(payload?.today?.disasterMap));
  } catch {
    renderPresence(null);
  }
}

function initPresence() {
  if (!String(APP_CONFIG.presenceEndpoint || "").trim()) return;
  sendPresence();
  clearInterval(presenceTimer);
  // 在席とみなされるのは直近300秒（CiDAO の ACTIVE_SEC）。その半分以下の間隔で合図を送る。
  // 2026-09-23: Vercel の関数呼び出しが無料枠に達したため 40秒 → 150秒。2026-11-06: 使用量削減で 150→300秒（CiDAO 側の猶予は 600秒）。
  // 画面を見ていない間（別のタブ・最小化）は送らず、戻ってきたときに1回送る。
  presenceTimer = setInterval(() => {
    if (document.hidden) return;
    sendPresence();
  }, 300 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) sendPresence();
  });
}

// 印西市公式オープンデータの追加レイヤー（消防・警察・市役所・緊急輸送路・鉄道・市版土砂災害）。
// 国土地理院版の土砂災害レイヤーとは別に「印西市公表」として並記する。
// 指定時期のずれで境界が異なる場合があるため、どちらかに寄せず両方を出典つきで示す方針。
const OPEN_DATA_LAYERS = {
  fire: { label: "消防署", marker: "消", color: "#d9534f", zoomLimit: 0 },
  police: { label: "警察機関", marker: "警", color: "#3b6fb6", zoomLimit: 0 },
  cityOffice: { label: "市役所・支所", marker: "市", color: "#2f855a", zoomLimit: 0 },
  // 道路・鉄道は線データ（KML由来）。点で置くと路線として読めないため線で描く
  emergencyRoute: { label: "緊急輸送路", marker: "路", color: "#b7791f", zoomLimit: 0, line: { weight: 5, opacity: 0.85 } },
  railway: { label: "鉄道", marker: "鉄", color: "#4b5563", zoomLimit: 0, line: { weight: 3, opacity: 0.8, dashArray: "8 5" } },
  // 土砂災害は点数が多いため、広域表示では描画せず拡大時のみ出す（描画負荷対策）
  landslideWarning: { label: "土砂災害警戒区域（市公表）", marker: "土", color: "#c05621", zoomLimit: 13 },
  landslideSpecial: { label: "土砂災害特別警戒区域（市公表）", marker: "特", color: "#9b2c2c", zoomLimit: 13 }
};
const openDataLayers = {};
const openDataCache = {};

Object.keys(OPEN_DATA_LAYERS).forEach(key => { openDataLayers[key] = L.layerGroup(); });

async function ensureOpenDataLayer(key) {
  const base = String(APP_CONFIG.openDataEndpoint || "").trim();
  if (!base || openDataCache[key]) return;
  try {
    const response = await fetch(`${base}?set=${encodeURIComponent(key)}`, {
      headers: { Accept: "application/json" }, cache: "no-store"
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    openDataCache[key] = payload;
    renderOpenDataLayer(key);
  } catch (error) {
    document.getElementById("map-status").textContent =
      `${OPEN_DATA_LAYERS[key].label}を取得できませんでした（${error?.message || "接続エラー"}）。`;
  }
}

function renderOpenDataLayer(key) {
  const payload = openDataCache[key];
  const spec = OPEN_DATA_LAYERS[key];
  const layer = openDataLayers[key];
  if (!payload || !layer) return;
  layer.clearLayers();
  // 拡大時のみ表示する設定のレイヤーは、ズームが浅いうちは描画しない
  if (spec.zoomLimit && map.getZoom() < spec.zoomLimit) return;

  // 線データ（緊急輸送路・鉄道）はポリラインで描く
  if (spec.line && Array.isArray(payload.lines) && payload.lines.length) {
    payload.lines.forEach(line => {
      if (!Array.isArray(line.path) || line.path.length < 2) return;
      const polyline = L.polyline(line.path, {
        color: spec.color,
        weight: spec.line.weight,
        opacity: spec.line.opacity,
        dashArray: spec.line.dashArray
      });
      polyline.bindPopup(`
        <div class="popup-title">${escapeHtml(line.name || spec.label)}</div>
        <div class="shelter-popup-badges"><span class="badge blue">${escapeHtml(spec.label)}</span></div>
        ${payload.note ? `<div class="popup-contact-note">${escapeHtml(payload.note)}</div>` : ""}
        <a href="https://www2.wagmap.jp/inzai/OpenData" target="_blank" rel="noreferrer">出典: 印西市わが街ガイド オープンデータ（CC BY 2.1 JP）</a>
      `);
      layer.addLayer(polyline);
    });
    return;
  }

  const bounds = map.getBounds();
  const wide = !spec.zoomLimit;
  (payload.features || []).forEach(feature => {
    const lat = Number(feature.latitude);
    const lng = Number(feature.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    // 大量データは画面内だけ描画する
    if (!wide && !bounds.contains([lat, lng])) return;
    const marker = L.marker([lat, lng], {
      icon: L.divIcon({
        className: "",
        html: `<div class="opendata-marker" style="background:${spec.color}" aria-label="${escapeAttribute(feature.name)}"><span>${escapeHtml(spec.marker)}</span></div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      })
    });
    marker.bindPopup(`
      <div class="popup-title">${escapeHtml(feature.name)}</div>
      <div class="shelter-popup-badges"><span class="badge blue">${escapeHtml(feature.category || spec.label)}</span></div>
      ${feature.address ? `<div>${escapeHtml(feature.address)}</div>` : ""}
      ${feature.phone ? `<div class="detail-meta">電話 ${escapeHtml(feature.phone)}</div>` : ""}
      ${feature.detail ? `<div class="detail-meta">${escapeHtml(feature.detail)}</div>` : ""}
      ${payload.note ? `<div class="popup-contact-note">${escapeHtml(payload.note)}</div>` : ""}
      <a href="https://www2.wagmap.jp/inzai/OpenData" target="_blank" rel="noreferrer">出典: 印西市わが街ガイド オープンデータ（CC BY 2.1 JP）</a>
    `);
    layer.addLayer(marker);
  });
}

// 表示中の大量データレイヤーを、地図移動のたびに描き直す
function refreshVisibleOpenDataLayers() {
  Object.keys(OPEN_DATA_LAYERS).forEach(key => {
    if (OPEN_DATA_LAYERS[key].zoomLimit && map.hasLayer(openDataLayers[key])) {
      renderOpenDataLayer(key);
    }
  });
}

// 気象庁の震源・震度情報を地図に表示する。
// list.json の cod（例 "+32.5+130.6+0/"）に震源座標と深さが含まれるため、
// 詳細JSONを追加取得せずに描画できる。印西市に震度記録がある地震を優先表示する。
const quakeLayer = L.layerGroup();
let quakeEvents = [];
let quakeJmaArchive = []; // 気象庁 list.json の全件（約1か月分・過去の再生に使う）

// "+35.8+140.1-10000/" 形式を {lat, lng, depthKm} へ。深さはm単位で入ることがある
function parseJmaCoordinate(cod) {
  const m = String(cod || "").match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  let depthKm = null;
  if (m[3] !== undefined) {
    const raw = Math.abs(Number(m[3]));
    // 1000以上はメートル表記とみなす（気象庁は深さをmで出す場合がある）
    depthKm = Number.isFinite(raw) ? (raw >= 1000 ? Math.round(raw / 1000) : raw) : null;
  }
  return { lat, lng, depthKm };
}

// 震度は "5-"（5弱）"6+"（6強）等の表記。地図の丸の大きさ・色に使う
function intensityRank(value) {
  const table = { "1": 1, "2": 2, "3": 3, "4": 4, "5-": 5, "5+": 6, "6-": 7, "6+": 8, "7": 9 };
  return table[String(value || "").trim()] ?? 0;
}

function intensityLabel(value) {
  const v = String(value || "").trim();
  if (v === "5-") return "5弱";
  if (v === "5+") return "5強";
  if (v === "6-") return "6弱";
  if (v === "6+") return "6強";
  return v || "-";
}

function quakeColor(rank) {
  if (rank >= 7) return "#7f1d1d";
  if (rank >= 5) return "#dc2626";
  if (rank >= 4) return "#ea580c";
  if (rank >= 3) return "#d97706";
  return "#0f766e";
}

function renderQuakeLayer() {
  quakeLayer.clearLayers();
  // 最新の1件だけを描く（2026-10-02 事業主指示「最新の地震だけの表示に」）。過去の地震は「⏪ 地震の再生」で見る
  quakeEvents.slice(0, 1).forEach((event, index) => {
    const pos = event.position;
    const rank = intensityRank(event.maxi);
    const color = quakeColor(rank);
    // 最新の1件だけ大きく描き、それ以前は小さく薄く（履歴として残す）
    const isLatest = index === 0;
    const radius = isLatest ? 10 + rank * 1.6 : 6 + rank;
    const marker = L.circleMarker([pos.lat, pos.lng], {
      radius,
      color: "#ffffff",
      weight: isLatest ? 2 : 1,
      fillColor: color,
      fillOpacity: isLatest ? 0.85 : 0.45
    });
    // M と最大震度の数値をピンに付ける（2026-10-02 事業主指示）。公開されている値だけ
    const label = typeof quakeLabelText === "function" ? quakeLabelText(event) : "";
    if (label) marker.bindTooltip(label, { permanent: true, direction: "top", offset: [0, -radius], className: `quake-label${isLatest ? " is-latest" : ""}` });
    marker.bindPopup(`
      <div class="popup-title">震源: ${escapeHtml(event.name || "不明")}</div>
      <div class="shelter-popup-badges">
        <span class="badge ${rank >= 4 ? "red" : "blue"}">最大震度 ${escapeHtml(intensityLabel(event.maxi))}</span>
        <span class="badge blue">M${escapeHtml(event.mag || "-")}</span>
      </div>
      <div>${escapeHtml(formatJmaDateTime(event.at))}</div>
      ${pos.depthKm !== null ? `<div class="detail-meta">深さ 約${escapeHtml(String(pos.depthKm))}km</div>` : ""}
      ${event.inzaiPending ? '<div class="popup-contact-note">印西市の震度は確認中です（気象庁の詳細待ち）。</div>' : event.inzaiIntensity ? `<div class="shelter-evidence"><strong>印西市の震度 ${escapeHtml(intensityLabel(event.inzaiIntensity))}</strong><span>市内の観測点で記録された震度です。</span></div>` : '<div class="popup-contact-note">印西市の震度記録はありません。</div>'}
      <a href="https://www.jma.go.jp/bosai/map.html#contents=earthquake_map" target="_blank" rel="noreferrer">出典: 気象庁 ${event.provisional ? "震度速報・震源に関する情報（P2P地震情報経由の仮表示）" : "震源・震度情報"}</a>
    `);
    quakeLayer.addLayer(marker);
  });
  if (quakeWaveReady) updateQuakeLiveWave();
}

// ============================================================
// 📰 公式発表・市長発信タイムライン
// CiDAO の /api/disaster/timeline（市公式ページ・防災速報・気象庁・市長SNSを
// 10分ごとに巡回し保存したもの）を、対象日を起点に時系列で読める形にする。
// 情報源の追加は CiDAO 管理画面（/admin/disaster-sources）で行い、ここでは表示だけを担う。
// ============================================================

async function refreshTimeline(manual = false) {
  const endpoint = String(APP_CONFIG.timelineEndpoint || "").trim();
  const status = document.getElementById("timeline-status");
  const list = document.getElementById("timeline-list");
  if (!endpoint || !status || !list) return;
  const date = getFormValue("incident-date") || dateStamp().replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
  const days = Number(getFormValue("timeline-days") || 1);
  if (manual) status.textContent = "公式発表を更新中です。";
  try {
    const params = new URLSearchParams({ date, days: String(days), _: String(Date.now()) });
    const response = await fetch(`${endpoint}?${params}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      // 503 はテーブル未作成・未設定の案内。故障ではないので文言をそのまま出す
      throw new Error(payload?.error || `HTTP ${response.status}`);
    }
    timelinePayload = payload;
    renderTimeline(payload);
  } catch (error) {
    status.classList.add("is-error");
    status.textContent = `公式発表を取得できませんでした（${error?.message || "接続エラー"}）。印西市の公式ページで確認してください。`;
    if (manual) appendSystemWorkLog("公式発表タイムライン", "blocked", `取得失敗: ${error?.message || "不明"}`, "CiDAOのタイムラインAPIと情報源の状態を確認する");
  }
}

function timelineDayKey(iso) {
  const d = toDateTimeLocal(iso);
  return d ? d.slice(0, 10) : "";
}

function timelineTime(iso) {
  const d = toDateTimeLocal(iso);
  return d ? d.slice(11, 16) : "--:--";
}

function renderTimeline(payload) {
  const status = document.getElementById("timeline-status");
  const list = document.getElementById("timeline-list");
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const sources = Array.isArray(payload?.sources) ? payload.sources : [];
  const enabledSources = sources.filter(s => s.enabled);
  const failed = enabledSources.filter(s => s.lastStatus && s.lastStatus !== "success");
  const lastFetched = enabledSources.map(s => s.lastFetchedAt).filter(Boolean).sort().pop();

  status.classList.remove("is-error");
  status.textContent = [
    `${items.length}件`,
    lastFetched ? `最終巡回 ${formatDateTime(toDateTimeLocal(lastFetched))}` : "",
    `情報源 ${enabledSources.length}`,
    failed.length ? `（取得失敗 ${failed.length}: ${failed.map(s => s.label).join("・")}）` : ""
  ].filter(Boolean).join(" ・ ");

  if (!items.length) {
    // 対象日が過去のまま「発表はありません」と出ると、災害の最中に
    // 「今日は何も出ていない」と誤読される。今日の件数を調べて誘導する
    const today = dateStamp().replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
    const viewing = getFormValue("incident-date") || today;
    list.innerHTML = `<div class="detail-empty">${escapeHtml(viewing)}の公式発表・発信はありません。</div>`;
    if (viewing !== today) checkTimelineToday(today);
    return;
  }

  // 日付ごとに見出しを挟み、同じ日の中は新しい順（上から最新を追う）
  const sorted = [...items].sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
  let currentDay = "";
  const html = [];
  sorted.forEach((item, index) => {
    const day = timelineDayKey(item.occurredAt);
    if (day !== currentDay) {
      currentDay = day;
      html.push(`<div class="timeline-day">${escapeHtml(day || "日時不明")}</div>`);
    }
    const trust = item.trust || "unverified";
    const trustCls = trust === "official" ? "is-official" : trust === "semi-official" ? "is-semi" : "";
    const change = item.changeType && item.changeType !== "new" ? item.changeType : "";
    const body = String(item.body || "").trim();
    const long = body.length > 160;
    html.push(`
      <article class="timeline-item ${trustCls} ${change === "cancel" ? "is-cancel" : ""}">
        <div class="timeline-time">${escapeHtml(timelineTime(item.occurredAt))}</div>
        <div class="timeline-body">
          <div class="timeline-source">
            <span class="timeline-trust ${trustCls}">${escapeHtml(TIMELINE_TRUST_LABEL[trust] || trust)}</span>
            <span>${escapeHtml(item.sourceLabel || item.sourceKind || "情報源不明")}</span>
            ${change ? `<span class="timeline-change ${change === "cancel" ? "is-cancel" : ""}">${escapeHtml(TIMELINE_CHANGE_LABEL[change] || change)}</span>` : ""}
          </div>
          <p class="timeline-title">${escapeHtml(item.title || "（見出しなし）")}</p>
          ${body ? `<p class="timeline-text ${long ? "is-clamped" : ""}" data-timeline-text="${index}">${escapeHtml(body)}</p>` : ""}
          ${long ? `<button class="timeline-more" type="button" data-timeline-more="${index}">続きを読む</button>` : ""}
          ${isHttpUrl(item.url) ? `<a class="timeline-link" href="${escapeAttribute(item.url)}" target="_blank" rel="noreferrer">出典を開く</a>` : ""}
        </div>
      </article>`);
  });
  list.innerHTML = html.join("");
}

// 対象日に発表が無いとき、今日は何件あるかを調べて切替リンクを出す
async function checkTimelineToday(today) {
  const endpoint = String(APP_CONFIG.timelineEndpoint || "").trim();
  const list = document.getElementById("timeline-list");
  if (!endpoint || !list) return;
  try {
    const params = new URLSearchParams({ date: today, days: "1", _: String(Date.now()) });
    const response = await fetch(`${endpoint}?${params}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) return;
    const payload = await response.json();
    const count = Array.isArray(payload?.items) ? payload.items.length : 0;
    if (!count) return;
    list.insertAdjacentHTML("beforeend",
      `<div class="timeline-today-hint">本日（${escapeHtml(today)}）は${count}件の発表があります。<button type="button" id="timeline-jump-today">今日の発表を見る</button></div>`);
    document.getElementById("timeline-jump-today")?.addEventListener("click", () => {
      const input = document.getElementById("incident-date");
      if (!input) return;
      input.value = today;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  } catch (error) {
    // 補助表示なので失敗しても何もしない
  }
}

// スマホでは縦に長く積むため、上部の「見たい情報へ」バーで各エリアへ飛べるようにする。
// 災害時に必要なのは 避難所・警報・公式発表 なので、その並びを優先している。
function initQuickNav() {
  const nav = document.getElementById("quick-nav");
  if (!nav) return;
  nav.addEventListener("click", (event) => {
    const button = event.target.closest("[data-jump]");
    if (!button) return;
    const target = document.getElementById(button.dataset.jump);
    if (!target) return;
    expandRightSection(target);   // 畳まれている右メニューの項目は開いてから移動する
    // バー自体が上部に固定されるので、その高さ分だけ余白をとって隠れないようにする
    const offset = nav.getBoundingClientRect().height + 8;
    const top = Math.max(0, target.getBoundingClientRect().top + window.pageYOffset - offset);
    window.scrollTo({ top, behavior: "smooth" });
    // 端末やブラウザ設定によっては smooth が無視されて動かないことがある（実測）。
    // 少し待って動いていなければ即時スクロールで確実に移動させる
    window.setTimeout(() => {
      if (Math.abs(window.pageYOffset - top) > 40) window.scrollTo(0, top);
    }, 350);
    nav.querySelectorAll(".quick-nav-btn").forEach(b => b.classList.toggle("is-current", b === button));
  });
}

function handleTimelineListClick(event) {
  const button = event.target.closest("[data-timeline-more]");
  if (!button) return;
  const text = document.querySelector(`[data-timeline-text="${button.dataset.timelineMore}"]`);
  if (!text) return;
  const clamped = text.classList.toggle("is-clamped");
  button.textContent = clamped ? "続きを読む" : "閉じる";
}

function initTimeline() {
  if (!String(APP_CONFIG.timelineEndpoint || "").trim()) return;
  refreshTimeline(false);
  clearInterval(timelineTimer);
  // 巡回は10分ごとなので、表示側は5分ごとに追従すれば十分
  timelineTimer = cidaoPollInterval(() => refreshTimeline(false), 5 * 60 * 1000);
}

function getShelterFilters() {
  return {
    hazard: getFormValue("shelter-hazard-filter") || "windFlood",
    kind: getFormValue("shelter-kind-filter") || "all",
    opening: getFormValue("shelter-opening-filter") || "all",
    keyword: getFormValue("shelter-keyword-filter").toLowerCase()
  };
}

function getFilteredShelters() {
  const filters = getShelterFilters();
  return officialShelters.filter(shelter => {
    if (filters.kind !== "all" && shelter.kind !== filters.kind) return false;
    if (filters.opening !== "all" && effectiveShelterOpening(shelter).status !== filters.opening) return false;
    if (filters.keyword && !`${shelter.name} ${shelter.address} ${shelter.district}`.toLowerCase().includes(filters.keyword)) return false;
    return true;
  });
}

function renderShelters() {
  const summary = document.getElementById("shelter-summary");
  const list = document.getElementById("shelter-list");
  const filters = getShelterFilters();
  const filtered = getFilteredShelters();
  const hazardLabels = { windFlood: "風水害", earthquake: "震災", landslide: "土砂災害" };
  const suitableCount = filtered.filter(shelter => shelter.suitableFor?.[filters.hazard]).length;
  const openCount = officialShelters.filter(shelter => effectiveShelterOpening(shelter).status === "open").length;
  const manualCount = Object.keys(shelterManualOverrides).length;
  const supersededCount = officialShelters.filter(shelter => effectiveShelterOpening(shelter).supersededManual).length;
  const updateTime = shelterPayload?.fetchedAt ? formatDateTime(toDateTimeLocal(shelterPayload.fetchedAt)) : "";
  summary.classList.remove("is-error");
  summary.innerHTML = `
    <strong>${escapeHtml(hazardLabels[filters.hazard] || filters.hazard)}対応 ${suitableCount} / 表示${filtered.length}施設</strong>
    <span>開設中 ${openCount}施設${manualCount ? `（手動入力 ${manualCount}件${supersededCount ? `・うち${supersededCount}件は公式で確認済み` : ""}）` : ""}${updateTime ? ` ・ ${escapeHtml(updateTime)}取得` : ""}</span>
    <span>${escapeHtml(shelterPayload?.openingInformation || "公式の開設発表を確認中です。")}</span>
    ${shelterPayload?.stale ? `<span class="shelter-stale">⚠ ${escapeHtml(lastBroadcastNote(shelterPayload))}市の発表でご確認ください。</span>` : ""}
  `;

  shelterLayer.clearLayers();
  filtered.forEach(shelter => {
    const suitable = Boolean(shelter.suitableFor?.[filters.hazard]);
    const effective = effectiveShelterOpening(shelter);
    const opening = effective.status;
    const marker = L.marker([Number(shelter.latitude), Number(shelter.longitude)], {
      icon: L.divIcon({
        className: "",
        html: `<div class="shelter-marker is-${escapeAttribute(opening)} ${effective.manual ? "is-manual" : ""} ${suitable ? "" : "is-unsuitable"}" aria-label="${escapeAttribute(shelter.name)}"><span>${opening === "open" ? "開" : suitable ? "避" : "!"}</span></div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      })
    });
    marker._shelterId = shelter.id;
    marker.bindPopup(buildShelterPopup(shelter, filters.hazard));
    marker.on("click", () => {
      selectedShelterId = shelter.id;
      renderShelterList(filtered, filters.hazard);
    });
    shelterLayer.addLayer(marker);
  });
  renderShelterList(filtered, filters.hazard);
}

function buildShelterPopup(shelter, hazard) {
  const hazardLabels = { windFlood: "風水害", earthquake: "震災", landslide: "土砂災害" };
  const openingLabels = { open: "開設中", closed: "閉鎖・開設終了", "not-announced": "開設発表なし" };
  const suitable = Boolean(shelter.suitableFor?.[hazard]);
  const evidence = shelter.openingEvidence;
  const effective = effectiveShelterOpening(shelter);
  const manual = effective.manual;
  return `
    <div class="popup-title">${escapeHtml(shelter.name)}</div>
    <div class="shelter-popup-badges">
      <span class="badge ${suitable ? "green" : "red"}">${escapeHtml(hazardLabels[hazard])}: ${suitable ? "対応可" : "対象外"}</span>
      <span class="badge ${effective.status === "open" ? "green" : effective.status === "closed" ? "gray" : "yellow"}">${escapeHtml(openingLabels[effective.status] || "開設発表なし")}${manual ? "（手動）" : ""}</span>
    </div>
    <div>${escapeHtml(shelter.kindLabel)} / ${escapeHtml(shelter.address)}</div>
    ${shelter.phone ? `<div class="detail-meta">電話 ${escapeHtml(shelter.phone)}</div>` : ""}
    ${effective.supersededManual ? `<div class="shelter-evidence"><strong>手動入力は公式発表で確認済み</strong><span>${escapeHtml(formatDateTime(toDateTimeLocal(effective.supersededManual.confirmedAt)))}に運用者が入力した内容は、市の公式発表と一致したため公式の表示に切り替えました。</span></div>` : ""}
    ${manual ? `<div class="shelter-evidence is-manual"><strong>手動入力（${escapeHtml(manual.source || "出典未記入")}）</strong><span>${escapeHtml(manualTimeLabel(manual) ? `${manualTimeLabel(manual)} ・ ` : "")}${escapeHtml(formatDateTime(toDateTimeLocal(manual.confirmedAt)))}に運用者が確認・入力。公式発表ではありません。</span></div>` : ""}
    ${evidence ? `<div class="shelter-evidence"><strong>${escapeHtml(evidence.title || "印西市防災速報")}</strong><span>${escapeHtml(truncateText(evidence.message || "", 140))}</span><a href="${escapeAttribute(evidence.sourceUrl)}" target="_blank" rel="noreferrer">公式発表を確認</a></div>` : manual ? "" : '<div class="popup-contact-note">現在の開設を示す公式発表は確認されていません。</div>'}
    <a href="https://www2.wagmap.jp/inzai/OpenData" target="_blank" rel="noreferrer">出典: 印西市わが街ガイド オープンデータ</a>
  `;
}

function renderShelterList(filtered, hazard) {
  const list = document.getElementById("shelter-list");
  if (!filtered.length) {
    list.innerHTML = '<div class="detail-empty">条件に一致する避難所はありません。</div>';
    return;
  }
  const openingLabels = { open: "開設中", closed: "閉鎖発表", "not-announced": "開設発表なし" };
  list.innerHTML = filtered.map(shelter => {
    const suitable = Boolean(shelter.suitableFor?.[hazard]);
    const effective = effectiveShelterOpening(shelter);
    return `
      <button class="shelter-list-item ${shelter.id === selectedShelterId ? "is-selected" : ""}" type="button" data-shelter-id="${escapeAttribute(shelter.id)}">
        <strong>${escapeHtml(shelter.name)}</strong>
        <span>${escapeHtml(shelter.kindLabel)} ・ ${suitable ? "災害対応可" : "この災害は対象外"}</span>
        <span class="shelter-opening is-${escapeAttribute(effective.status)}">${escapeHtml(openingLabels[effective.status] || "開設発表なし")}${effective.manual ? "（手動）" : ""}</span>
      </button>`;
  }).join("");
}

function handleShelterListClick(event) {
  const button = event.target.closest("[data-shelter-id]");
  if (!button) return;
  const shelter = officialShelters.find(item => item.id === button.dataset.shelterId);
  if (!shelter) return;
  selectedShelterId = shelter.id;
  map.setView([Number(shelter.latitude), Number(shelter.longitude)], Math.max(map.getZoom(), 15));
  shelterLayer.eachLayer(marker => {
    if (marker._shelterId === shelter.id) marker.openPopup();
  });
  renderShelterList(getFilteredShelters(), getShelterFilters().hazard);
}

function showShelterFloodLayers() {
  setFormValue("shelter-hazard-filter", "windFlood");
  ["floodMax", "inland", "shelters"].forEach(name => {
    const input = document.querySelector(`[data-overlay="${name}"]`);
    if (input) input.checked = true;
    toggleOverlay(name, true);
  });
  renderShelters();
  map.fitBounds(INZAI_BOUNDS);
  document.getElementById("map-status").textContent = "公式の洪水・内水浸水想定と風水害対応避難所を重ねています。";
}

// ============================================================
// 右メニューの折り畳み（2026-10-11 事業主指示）
// 右パネルの各セクションは既定で畳み、見出し（h2）を押して開閉する。⚙ 表示設定で
// ①常時展開するセクション ②「見たいもの」の各ボタンを押したとき一緒に開くセクション を選べる。
// 設定は端末の localStorage に保存する。「見たいもの」は開くだけで、すでに開いているものは閉じない。
// ⚠ PRESETS は後方の const なので、initRightAccordion はファイル末尾から呼ぶ（TDZ 回避）。
// ============================================================
const RIGHT_ACC_ITEMS = [
  ["warning", "警報・注意報"],
  ["amedas", "いまの雨量"],
  ["river", "沼・川の水位"],
  ["timeline", "公式発表・市長発信"],
  ["shelter", "避難所 開設・安全確認"],
  ["sns", "SNS新着巡回"],
  ["quake", "気象庁 地震情報"],
  ["damage", "被害・確認候補"],
  ["detail", "地点・道路区間詳細"],
  ["photo", "写真確認キュー"],
  ["locq", "場所確認待ち"],
  ["snslog", "SNS収集履歴"],
  // 左メニュー（2026-10-11 事業主指示「左のメニューも冗長すぎる。畳んで」）
  ["layer", "［左］レイヤー"],
  ["sim", "［左］CBI独自シミュレーション"],
  ["shelterctl", "［左］避難所安全確認"],
  ["filter", "［左］状況フィルター"],
  ["summary", "［左］整合サマリー"]
];
// 「見たいもの」ごとの既定（利用者が設定画面で上書きできる）
const RIGHT_PRESET_DEFAULTS = {
  kansui: ["layer", "damage", "detail"],
  kansuiOnly: ["layer", "damage", "detail"],
  passedOnly: ["layer", "damage", "detail"],
  links: [],
  flood: ["layer", "warning", "river"],
  shelter: ["layer", "shelter", "timeline"],
  shelterPin: ["shelter"],
  rain: ["layer", "warning", "amedas", "river"],
  rail: ["layer", "timeline"],
  closures: ["layer", "timeline"],
  teiden: ["timeline"],
  fireMail: ["timeline"],
  quake: ["quake", "warning"],
  landslide: ["layer", "warning", "timeline"]
};
const RIGHT_PINNED_KEY = "cbi-disaster-right-pinned-v1";
const RIGHT_PRESET_KEY = "cbi-disaster-right-preset-v1";

function rightStoreGet(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    return fallback;
  }
}

function rightStoreSet(key, value) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // 保存できなくても画面は動く
  }
}

function rightKeys() {
  return RIGHT_ACC_ITEMS.map(item => item[0]);
}

// 未設定のときの既定は警報・注意報だけ常時展開（2026-10-11 事業主指示）。設定画面で外すと [] を保存して尊重する
const RIGHT_PINNED_DEFAULT = ["warning"];

function rightPinned() {
  const saved = rightStoreGet(RIGHT_PINNED_KEY, null);
  if (!Array.isArray(saved)) return RIGHT_PINNED_DEFAULT.slice();
  return saved.filter(key => rightKeys().includes(key));
}

function rightPresetKeys(name) {
  const saved = rightStoreGet(RIGHT_PRESET_KEY, {});
  const mine = saved && Array.isArray(saved[name]) ? saved[name] : RIGHT_PRESET_DEFAULTS[name] || [];
  return mine.filter(key => rightKeys().includes(key));
}

function rightSection(key) {
  return document.querySelector(`.side-panel .panel-section[data-acc="${key}"]`);
}

function setRightSectionOpen(section, open) {
  if (!section) return;
  section.classList.toggle("is-collapsed", !open);
  section.querySelector("h2")?.setAttribute("aria-expanded", String(open));
}

// 外から（ジャンプ・警告帯のクリックなど）その場所を見せたいとき、畳まれていれば開く
function expandRightSection(target) {
  const section = target?.closest?.(".side-panel .panel-section[data-acc]");
  if (section) setRightSectionOpen(section, true);
}

// 「見たいもの」が開いた項目（そのボタンを押す前は畳まれていたものだけ）。外したときに畳む対象
const rightOpenedByPreset = {};

function openRightForPreset(name) {
  const opened = new Set(rightOpenedByPreset[name] || []);
  rightPresetKeys(name).forEach(key => {
    const section = rightSection(key);
    if (!section) return;
    // もともと開いていた項目（常時展開・手で開いた・ほかのボタンが開いた）は、このボタンの持ち分にしない
    if (section.classList.contains("is-collapsed")) opened.add(key);
    setRightSectionOpen(section, true);
  });
  rightOpenedByPreset[name] = opened;
}

// ボタンを外したとき、そのボタンが開いた項目を畳む。常時展開・ほかの押下中ボタンが使う項目は残す
function closeRightForPreset(name) {
  const mine = rightOpenedByPreset[name];
  delete rightOpenedByPreset[name];
  if (!mine || !mine.size) return;
  const pinned = rightPinned();
  const stillUsed = new Map();   // 項目 → それを使っている押下中の別ボタン
  Object.entries(PRESETS).forEach(([other, preset]) => {
    if (other === name || other === "reset") return;
    // 利用者が実際に押したボタンだけを数える（開いた直後から押下扱いの「冠水した道」などは含めない）
    if (!(other in rightOpenedByPreset)) return;
    const boxes = presetBoxes(preset);
    if (!boxes.length || !boxes.every(box => box.checked)) return;
    rightPresetKeys(other).forEach(key => { if (!stillUsed.has(key)) stillUsed.set(key, other); });
  });
  mine.forEach(key => {
    if (pinned.includes(key)) return;
    if (stillUsed.has(key)) {
      // 別の押下中ボタンが使うので開いたまま残し、そのボタンが外されたときに畳めるよう持ち分を渡す
      const heir = stillUsed.get(key);
      (rightOpenedByPreset[heir] = rightOpenedByPreset[heir] || new Set()).add(key);
      return;
    }
    setRightSectionOpen(rightSection(key), false);
  });
}

// 「↺ 最初の表示」：常時展開に設定したものだけ開いた状態へ戻す
function resetRightAccordion() {
  Object.keys(rightOpenedByPreset).forEach(key => delete rightOpenedByPreset[key]);
  const pinned = rightPinned();
  rightKeys().forEach(key => setRightSectionOpen(rightSection(key), pinned.includes(key)));
}

function renderRightSettings() {
  const body = document.getElementById("right-settings-body");
  if (!body) return;
  const pinned = rightPinned();
  const checks = (group, selected) => RIGHT_ACC_ITEMS.map(([key, label]) =>
    `<label><input type="checkbox" data-rs-group="${group}" value="${key}"${selected.includes(key) ? " checked" : ""}>${label}</label>`
  ).join("");
  const presetBlocks = Object.entries(PRESETS)
    .filter(([name]) => name !== "reset")
    .map(([name, preset]) => `
      <details class="rs-preset">
        <summary>${preset.label || name}</summary>
        <div class="rs-checks">${checks("preset:" + name, rightPresetKeys(name))}</div>
      </details>`).join("");
  body.innerHTML = `
    <div>
      <h3>常時展開にする項目</h3>
      <p class="rs-note">チェックした項目は、開いたとき・「最初の表示」のときに必ず開いた状態になります。それ以外は畳んであります。</p>
      <div class="rs-checks">${checks("pinned", pinned)}</div>
    </div>
    <div>
      <h3>「見たいもの」を押したとき一緒に開く項目</h3>
      <p class="rs-note">ボタンごとに選べます。すでに開いている項目は閉じません。</p>
      ${presetBlocks}
    </div>
    <div><button type="button" class="text-button" id="right-settings-reset">設定を初期値に戻す</button></div>`;
}

function initRightAccordion() {
  const panel = document.querySelector(".workspace");
  if (!panel) return;
  // 見出し（h2）を押して開閉。更新ボタンなど見出し行の中のほかのボタンには反応しない（左右の両パネル）
  panel.querySelectorAll(".side-panel .panel-section[data-acc]").forEach(section => {
    const head = section.querySelector("h2");
    if (!head) return;
    head.setAttribute("role", "button");
    head.setAttribute("tabindex", "0");
  });
  const toggle = (event) => {
    const head = event.target.closest?.(".side-panel .panel-section[data-acc] h2");
    if (!head) return;
    if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
    if (event.type === "keydown") event.preventDefault();
    const section = head.closest(".panel-section");
    setRightSectionOpen(section, section.classList.contains("is-collapsed"));
  };
  panel.addEventListener("click", toggle);
  panel.addEventListener("keydown", toggle);
  panel.addEventListener("change", (event) => {
    const box = event.target.closest?.("input[data-rs-group]");
    if (!box) return;
    const group = box.dataset.rsGroup;
    const selected = [...panel.querySelectorAll(`input[data-rs-group="${group}"]:checked`)].map(el => el.value);
    if (group === "pinned") {
      rightStoreSet(RIGHT_PINNED_KEY, selected);
      // 常時展開に足したものは、その場でも開く（外したものは次回から畳む）
      if (box.checked) setRightSectionOpen(rightSection(box.value), true);
    } else {
      const saved = rightStoreGet(RIGHT_PRESET_KEY, {}) || {};
      saved[group.replace(/^preset:/, "")] = selected;
      rightStoreSet(RIGHT_PRESET_KEY, saved);
    }
  });
  panel.addEventListener("click", (event) => {
    if (!event.target.closest?.("#right-settings-reset")) return;
    rightStoreSet(RIGHT_PINNED_KEY, null);
    rightStoreSet(RIGHT_PRESET_KEY, null);
    renderRightSettings();
    resetRightAccordion();
  });
  renderRightSettings();
  resetRightAccordion();
}

// 用途別ワンタップ切替（2026-09-10追加）。
// レイヤーが34種あり、目的の組み合わせを自分で作るのが大変なため、
// 「冠水した道路が見たい」「公式リンクが見たい」といった用途から入れるようにする。
// 2026-09-26 から、「↺ 最初の表示」以外は足す／外すの切り替え（applyTogglePreset）。on（boundary を除く）か
// toggle に挙げた層を足し、もう一度押すと外す。以前は押すとその構成へ入れ替えていた（他はいったんOFF）。
// 「↺ 最初の表示」だけは on の状態へ入れ替える。
const PRESETS = {
  // 需要が多い2つを先頭に置いている
  // 開いたときの既定でもある（index.html の checked ／ initInitialOverlays と同じ内容にする）。
  // 2026-09-21 に records（被害・確認候補のピン）を外した。冠水の道を見るボタンなので、
  // SNS 由来の被害候補ピンまで出すと地図が読めないため（中司さんの実機指摘）
  kansui: {
    label: "冠水した道・通れた道",
    // leveeBreach（北印旛沼の決壊）は 2026-10-09 に外した：開口部は塞がり（荒締切が10/3に完了）過去の記録になったため
    on: ["boundary", "kansui", "passedRoads"],
    // kinds＝凡例の🔴通れない道・🔵通れた道のしぼり込み（passedKindFilter）。押すと両方に戻す（2026-10-25）
    kinds: { passed: true, blocked: true },
    openGroups: ["🚗"],
    focus: "layer-panel"
  },
  // 2026-10-11 事業主指示「通れる道路と通れない道路のボタンを分離したい」。上の kansui（両方まとめて）はそのまま残し、
  // 片方だけ見たいときのための個別ボタンを追加。kansui 単体がこの地図の冠水の投稿（＝通れない道の実績）。
  // off を指定しているのでトグルではなく「押すたびに on を必ずON・off を必ずOFF」の決め打ちボタンになる
  // （上の kansui ボタンが常に両方ONにするため、トグルのままだと keep 計算で OFF が無効化されてしまう）
  // 2026-10-25 事業主指摘「雨量での通れない道を出力できなくなった」。以前は passedRoads の層ごとOFFにしていたため、
  // この地図で記録された「通れない」（kind=blocked・雨量つき）まで消え、雨量でしぼり込むとみんつくの冠水（雨量なし）も
  // 出ず、何も出なかった。層は ON のまま、凡例の🔴🔵と同じ「種類のしぼり込み」（kinds）で分ける
  kansuiOnly: {
    label: "冠水した道（通れない道）のみ",
    on: ["boundary", "kansui", "passedRoads"],
    off: [],
    kinds: { passed: false, blocked: true },
    openGroups: ["🚗"]
  },
  passedOnly: {
    label: "通れた道のみ",
    on: ["boundary", "passedRoads"],
    off: ["kansui"],
    kinds: { passed: true, blocked: false },
    openGroups: ["🚗"]
  },
  links: {
    label: "公式リンク集",
    // レイヤーではなく左パネルの2つのアコーディオンを開いて見せる。
    // 層は切り替えない（足す切り替えにしたとき、被害・確認候補が他のボタンで ON になるだけで濃く見えたため）
    toggle: [],
    openAcc: ["🚫", "📄"],
    focus: "acc"
  },
  flood: {
    label: "浸水の想定",
    on: ["boundary", "records", "floodMax", "floodKeizoku", "kaokuHanran"],
    openGroups: ["🌊"],
    focus: "layer-panel"
  },
  shelter: {
    label: "避難所",
    on: ["boundary", "records", "shelters", "wells", "floodMax"],
    openGroups: ["🏫"],
    focus: "layer-panel"
  },
  // 用途別の画面（rain／fire／quake／road／infra）で、必要なときだけ避難所のピンを足す（2026-10-24 事業主指示）。
  // 上の shelter は被害候補・浸水想定まで一緒に出すので「まとめて見る」専用。こちらはピンだけ
  shelterPin: {
    label: "避難所",
    toggle: ["shelters"]
  },
  // 通行止めの用途で SNSの通行情報を足す／外すボタン（2026-10-24）。左の層一覧の🚗グループは冠水の用途だけなので、
  // 通行止めの画面ではこのボタンが唯一の入り口。冠水の用途では層一覧から切り替えるので、このボタンは出さない
  snsRoads: {
    label: "SNSの通行情報",
    toggle: ["snsRoads"]
  },
  // 土砂キキクルは前に降った雨も数に入れる（土壌雨量指数）。大雨の後は
  // 少ない雨でも崩れるおそれがあるため、いまの雨と一緒に出す（2026-09-29 県の台風26号への注意を受けて）
  rain: {
    label: "いまの雨",
    on: ["boundary", "records", "rainNowcast", "kikikuruInund", "kikikuruFlood", "kikikuruLand"],
    openGroups: ["🌧"],
    focus: "layer-panel"
  },
  // 市が発表した鉄道の運休・遅れ。路線の線（鉄道）も一緒に出して、
  // どの区間が止まっているかを位置関係で読めるようにする
  rail: {
    label: "鉄道の運休・遅れ",
    on: ["boundary", "railStatus", "railway"],
    openGroups: ["🏫"],
    focus: "layer-panel"
  },
  // 役所が発表した通行止め。場所の文章しかないので、左の一覧まで移動して見せる（2026-09-22 事業主指示）
  // 通行止めは入れ替えずに「足す」切り替え（2026-09-26 事業主指示：冠水した道と一緒に見られるように）。
  // toggle に挙げた層をまとめて ON／OFF し、ほかの層（冠水・通れた道など）はそのまま残す
  closures: {
    label: "通行止め",
    toggle: ["roadClosures", "prefKisei"],
    openGroups: ["🏫"],
    focus: "#road-closures-list"
  },
  // 東京電力パワーグリッドの停電情報（左パネルの「⚡ いまの停電」の枠）を開いて見せる（2026-09-28 事業主指示）。
  // 2026-09-30 円表示を公開：押すと停電の円（層 teiden）を足す。もう一度押すと外す。
  // 2026-10-01 事業主指示：押したら地図のまま円を見せる（左の枠を開いてスマホで下へ飛ばさない）。結果は地図の上に数秒だけ出す
  teiden: {
    label: "停電",
    toggle: ["teiden"]
  },
  // 消防情報（2026-10-11追加・事業主指示「停電と地震の間」）。押すと fireMail 層を足す。もう一度押すと外す。
  fireMail: {
    label: "消防情報",
    toggle: ["fireMail"]
  },
  // 救急支援活動（2026-10-12・救急車の稼働状況を見る用）。押すと fireEms 層を足す。もう一度押すと外す
  fireEms: {
    label: "救急支援",
    toggle: ["fireEms"]
  },
  // 事故（2026-10-21・事業主指示「消防情報でくる事故情報のボタンがない」）。押すと fireAccident 層を足す。もう一度押すと外す
  fireAccident: {
    label: "事故",
    toggle: ["fireAccident"]
  },
  // 消防の過去の記録（2026-12-02・事業主「傾向分析の機能が反映されていない」＝消防の画面に入口が無かった）。
  // 押すと 🗂 履歴の層を足す（地図はそのまま）。もう一度押すと外す。期間・種類・濃淡は左の「🗂 消防の履歴」の操作欄で変える
  fireHistory: {
    label: "過去の記録",
    toggle: ["fireHistory"]
  },
  // 全国の地震（2026-10-02 事業主指示「地震のボタンがない」）。押すと震源の層（quakes）を足し、
  // 最新の地震の波紋と右上の再生の枠が出て、地図は日本全体へ。もう一度押すと外して元の位置へ。
  // 左のチェック欄から ON にしたときは地図を動かさない（同日「印西周辺を見たままでも震源を出せるように」）
  quake: {
    label: "地震",
    toggle: ["quakes"],
    onApply: () => focusQuakeOnPress()
  },
  landslide: {
    label: "土砂災害",
    on: ["boundary", "records", "landslide", "landslideWarning", "landslideSpecial"],
    openGroups: ["🌊"],
    focus: "layer-panel"
  },
  // 読み込み直後と同じ状態へ戻す（index.html の checked と、初期化の toggleOverlay と揃える）
  reset: {
    label: "最初の表示",
    // snsRoads は index.html で初期 ON なのに入っておらず、押すと消えていた（2026-09-26 事業主指示で追加）
    on: ["boundary", "kansui", "passedRoads", "snsRoads"],
    openGroups: ["🚗"],
    focus: null
  }
};

// 「見たいもの」のボタンは「↺ 最初の表示」以外すべて、足す／外すの切り替え（2026-09-26 事業主指示：
// 「それぞれのボタンの組み合わせ表示ができない」）。押すとそのボタンの層を足し、もう一度押すと外す。
// ほかのボタンで出している層はそのまま残す。印西市境界（boundary）はどのボタンでも外さない。
// ボタンの層は toggle（明示）か on から boundary を除いたもの。
function presetLayers(preset) {
  return (preset.toggle || preset.on || []).filter(key => key !== "boundary");
}

function presetBoxes(preset) {
  return presetLayers(preset).map(key => document.querySelector(`[data-overlay="${key}"]`)).filter(Boolean);
}

// 層がすべて ON のボタンだけ濃く表示する（チェックボックスを直接触ったときも呼ぶ）
function syncTogglePresets() {
  Object.entries(PRESETS).forEach(([name, preset]) => {
    if (name === "reset") return;
    const boxes = presetBoxes(preset);
    const offBoxes = (preset.off || [])
      .map(key => document.querySelector(`input[data-overlay="${key}"]`))
      .filter(Boolean);
    const allOn = boxes.length > 0 && boxes.every(box => box.checked) && offBoxes.every(box => !box.checked) && presetKindsMatch(preset);
    const button = document.querySelector(`.preset-btn[data-preset="${name}"]`);
    button?.classList.toggle("is-current", allOn);
    button?.setAttribute("aria-pressed", String(allOn));
  });
}

// 凡例の🔴通れない道・🔵通れた道のしぼり込み（passedKindFilter）を、ボタンの kinds に合わせる（2026-10-25）。
// passedKindFilter は後方の var なので、初期化の早い段階では undefined（そのときは両方表示とみなす）
function presetKindsMatch(preset) {
  if (!preset.kinds) return true;
  return Object.entries(preset.kinds).every(([kind, on]) => Boolean(passedKindFilter?.[kind] ?? true) === on);
}

function applyPresetKinds(kinds) {
  if (!kinds || typeof passedKindFilter === "undefined") return;
  Object.assign(passedKindFilter, kinds);
  renderPassedRoadsLayer();
  if (snsRoadsLoaded) renderSnsRoads();
}

function applyTogglePreset(name, preset) {
  // off 指定があるボタン（例：通れない道のみ／通れた道のみ）はトグルにしない。
  // 「冠水した道・通れた道」ボタンが両方 ON のままだと、トグルの keep 計算でこちらの OFF が無効化されるため、
  // 押すたびに on を必ず ON・off を必ず OFF にする「状態を決め打ちする」ボタンにする（2026-10-11追加）
  if (preset.off) {
    applyPresetKinds(preset.kinds);   // 層を ON にして読み込む前に決めておく（読み込み後の描き直しが、このしぼり込みで出る）
    (preset.on || []).forEach(key => {
      const box = document.querySelector(`input[data-overlay="${key}"]`);
      if (box && !box.checked) box.click();
    });
    preset.off.forEach(key => {
      const box = document.querySelector(`input[data-overlay="${key}"]`);
      if (box && box.checked) box.click();
    });
    if (typeof preset.onApply === "function") preset.onApply();
    document.querySelectorAll("details.layer-group").forEach(group => {
      const head = group.querySelector("summary")?.textContent || "";
      if ((preset.openGroups || []).some(mark => head.includes(mark))) group.open = true;
    });
    openRightForPreset(name);
    syncTogglePresets();
    syncMapLegend();
    return;
  }
  const boxes = presetBoxes(preset);
  // 1つでも OFF なら全部 ON に、全部 ON なら外す。層を持たないボタン（公式リンク集）は開くだけ
  // 層は全部 ON でも、通れない/通れたのしぼり込みがこのボタンと違うときは「押された」とみなして合わせる（外さない）
  const turnOn = !boxes.length || boxes.some(box => !box.checked) || !presetKindsMatch(preset);
  if (turnOn) {
    applyPresetKinds(preset.kinds);
    boxes.forEach(box => { if (!box.checked) box.click(); });
    // ボタンから ON にしたときだけの後処理（🌍 地震：日本全体へ移動。チェック欄から ON にしたときは動かさない）
    if (typeof preset.onApply === "function") preset.onApply();
  } else {
    // 外すときは、ほかに ON のままのボタンが使っている層（被害・確認候補など）は残す
    const keep = new Set();
    Object.entries(PRESETS).forEach(([other, p]) => {
      if (other === name || other === "reset") return;
      const otherBoxes = presetBoxes(p);
      if (otherBoxes.length && otherBoxes.every(box => box.checked)) presetLayers(p).forEach(key => keep.add(key));
    });
    boxes.forEach(box => { if (box.checked && !keep.has(box.dataset.overlay)) box.click(); });
    closeRightForPreset(name);   // このボタンが開いた右・左メニューの項目を畳む（2026-10-11 事業主指示）
  }
  if (turnOn) {
    // 関係するグループを開く（ほかのグループは閉じない）
    document.querySelectorAll("details.layer-group").forEach(group => {
      const head = group.querySelector("summary")?.textContent || "";
      if ((preset.openGroups || []).some(mark => head.includes(mark))) group.open = true;
    });
    document.querySelectorAll(".left-panel > details.acc").forEach(acc => {
      const head = acc.querySelector("summary")?.textContent || "";
      if ((preset.openAcc || []).some(mark => head.includes(mark))) acc.open = true;
    });
    openRightForPreset(name);
    const panel = document.querySelector(".left-panel");
    if (preset.focus === "acc" && panel) {
      const target = [...document.querySelectorAll(".left-panel > details.acc[open]")]
        .find(acc => (preset.openAcc || []).some(mark => (acc.querySelector("summary")?.textContent || "").includes(mark)));
      // panel.scrollTop だけだと、ページごと動くスマホでは枠まで行かなかった（2026-09-28）。
      // scrollIntoView は PC では左パネルの中、スマホではページを動かす
      target?.scrollIntoView({ block: "start" });
    } else if (preset.focus?.startsWith("#")) {
      setTimeout(() => {
        const el = document.querySelector(preset.focus);
        (el?.hidden ? el.previousElementSibling : el)?.scrollIntoView({ block: "nearest" });
      }, 600);
    }
  }
  syncTogglePresets();
  syncMapLegend();
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return;
  if (name !== "reset") { applyTogglePreset(name, preset); return; }
  // ↺ 最初の表示だけは、既定の状態へ入れ替える。用途を選んでいるときはその用途の最初の層（VIEWS・2026-10-24）
  const wanted = new Set((typeof viewLayers === "function" && viewLayers()) || preset.on || []);
  applyPresetKinds({ passed: true, blocked: true });   // 通れない/通れたのしぼり込みも両方に戻す（2026-10-25）
  // チェックを入れ替える。change イベントを起こすため click() を使う
  document.querySelectorAll("[data-overlay]").forEach(box => {
    const want = wanted.has(box.dataset.overlay);
    if (box.checked !== want) box.click();
  });
  // 関係するグループを開き、それ以外は畳んでおく
  document.querySelectorAll("details.layer-group").forEach(group => {
    const head = group.querySelector("summary")?.textContent || "";
    group.open = (preset.openGroups || []).some(mark => head.includes(mark));
  });
  document.querySelectorAll(".left-panel > details.acc").forEach(acc => {
    const head = acc.querySelector("summary")?.textContent || "";
    acc.open = (preset.openAcc || []).some(mark => head.includes(mark));
  });
  resetRightAccordion();
  // 既定の状態に含まれるボタン（🚗 冠水した道・通れた道）が濃くなる
  document.querySelectorAll(".preset-btn").forEach(b => b.classList.remove("is-current"));
  syncTogglePresets();
  document.querySelector(`.preset-btn[data-preset="${name}"]`)?.scrollIntoView({ inline: "nearest", block: "nearest" });
  syncMapLegend();

  const panel = document.querySelector(".left-panel");
  if (!panel) return;
  if (preset.focus === "acc") {
    const target = document.querySelector(".left-panel > details.acc[open]");
    if (target) panel.scrollTop = target.offsetTop - panel.offsetTop - 8;
  } else if (preset.focus === "layer-panel") {
    panel.scrollTop = 0;
  } else if (preset.focus?.startsWith("#")) {
    // 一覧は読み込み後に高さが変わるので、少し待ってから寄せる（PCは左パネルの中、スマホはページごと）
    // 初回は読み込みが終わるまで一覧が隠れているので、そのときは真上のチェックの行へ寄せる（一覧はその下に開く）
    setTimeout(() => {
      const el = document.querySelector(preset.focus);
      (el?.hidden ? el.previousElementSibling : el)?.scrollIntoView({ block: "start" });
    }, 600);
  }
}

// ============================================================
// 🗑 市民記録の管理（運営用・2026-09-21）
// いたずらや誤った記録を地図から伏せる。API の DELETE に ?moderate=1 と合言葉ヘッダを付ける。
// 行は消さない（hidden=true）ので、間違えても戻せるし、繰り返すいたずらの端末も追える。
// 合言葉は CiDAO の環境変数（DISASTER_MODERATION_KEY、無ければ CRON_SECRET）と同じもの。
// この端末の localStorage にだけ保存し、コードにもサイトにも書かない。
// ============================================================
const MODERATION_KEY_STORAGE = "cbi-disaster-moderation-key-v1";

function moderationKey() {
  try { return localStorage.getItem(MODERATION_KEY_STORAGE) || ""; } catch { return ""; }
}

function askModerationKey() {
  const input = prompt("運営用の合言葉を入れてください（この端末にだけ保存します）", "");
  const value = String(input ?? "").trim();
  if (!value) return "";
  try { localStorage.setItem(MODERATION_KEY_STORAGE, value); } catch {}
  return value;
}

function moderationEndpoint() {
  return String(APP_CONFIG.passedRoadsEndpoint || "").trim();
}

function setModerateStatus(html) {
  const list = document.getElementById("moderate-list");
  if (list) list.innerHTML = html;
}

async function loadModerationList() {
  const endpoint = moderationEndpoint();
  if (!endpoint) { setModerateStatus("<p>配信先が設定されていません。</p>"); return; }
  const key = moderationKey() || askModerationKey();
  if (!key) { setModerateStatus("<p>合言葉が入力されていないため表示できません。</p>"); return; }
  setModerateStatus("<p>読み込み中…</p>");
  try {
    const response = await fetch(`${endpoint}?all=1`, { headers: { "x-moderation-key": key }, cache: "no-store" });
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      setModerateStatus("<p class=\"is-error\">合言葉が違います。「一覧を読み直す」でもう一度入れてください。</p>");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const roads = payload.roads || [];
    if (!roads.length) { setModerateStatus("<p>記録はありません。</p>"); return; }
    setModerateStatus(roads.map(road => {
      const what = road.kind === "blocked" ? "🚫 通れない" : "🔵 通れた";
      const how = road.source === "map" ? "地図で記録" : "GPS";
      const shape = road.pointCount > 1 ? `線 ${road.pointCount}点・約${Math.round(road.lengthM || 0)}m` : "地点";
      return `<div class="moderate-row ${road.hidden ? "is-hidden-row" : ""}">` +
        `<div><strong>${what}</strong> ${escapeHtml(formatDateTime(toDateTimeLocal(road.endedAt)) || "時刻不明")}` +
        `<span class="moderate-meta">${escapeHtml(how)}・${escapeHtml(shape)}${road.note ? "・" + escapeHtml(road.note) : ""}` +
        `${road.hidden ? "・<em>伏せ済み</em>" : ""}</span></div>` +
        `<div class="moderate-row-buttons">` +
        `<button type="button" data-moderate-focus="${escapeAttribute(String(road.id))}">地図で見る</button>` +
        `<button type="button" class="${road.hidden ? "" : "is-danger"}" data-moderate-id="${escapeAttribute(String(road.id))}" data-moderate-hide="${road.hidden ? "0" : "1"}">${road.hidden ? "戻す" : "伏せる"}</button>` +
        `</div></div>`;
    }).join(""));
  } catch (error) {
    setModerateStatus(`<p class="is-error">取得できません（${escapeHtml(error?.message || "接続エラー")}）</p>`);
  }
}

// みんつくの投稿を CBI の地図から伏せる／戻す（本家のデータには触らない）
async function moderateKansui(id, hide) {
  const endpoint = String(APP_CONFIG.kansuiEndpoint || "").trim();
  const key = moderationKey();
  if (!endpoint || !key) return false;
  const url = `${endpoint}?id=${encodeURIComponent(id)}&moderate=1${hide ? "" : "&restore=1"}`;
  const response = await fetch(url, { method: "DELETE", headers: { "x-moderation-key": key } });
  if (response.status === 403) throw new Error("合言葉が違います");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  // 取り直して地図に反映する（一般向けは10分キャッシュだが、運営の取得は no-store）
  kansuiLoaded = false;
  await ensureKansuiLayer();
  return true;
}

// 地図のポップアップの「🗑 この投稿を地図から伏せる」
document.addEventListener("click", async event => {
  const button = event.target.closest?.("[data-kansui-hide]");
  if (!button) return;
  if (!confirm("このみんつくの投稿を、CBIの地図から伏せます。よろしいですか？（みんつく本家からは消えません。あとで戻せます）")) return;
  button.disabled = true;
  button.textContent = "伏せています…";
  try {
    await moderateKansui(button.dataset.kansuiHide, true);
    map.closePopup();
  } catch (error) {
    button.disabled = false;
    button.textContent = `伏せられませんでした（${error?.message || "接続エラー"}）`;
  }
});

// 運営：「今回の大雨」の開始日時を入れ替える（「🗑 市民記録の管理」の中）。次の大雨のときに使う
document.addEventListener("click", async event => {
  if (!event.target.closest?.("#event-start-save")) return;
  const input = document.getElementById("event-start-input");
  const status = document.getElementById("event-start-status");
  const value = input?.value || "";
  if (!value) { if (status) status.textContent = "日時を入れてください"; return; }
  const endpoint = moderationEndpoint();
  let key = moderationKey() || askModerationKey();
  if (!endpoint || !key) return;
  const send = k => fetch(`${endpoint}?setting=eventStart`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "x-moderation-key": k },
    body: JSON.stringify({ eventStart: new Date(value).toISOString() })
  });
  try {
    let response = await send(key);
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      key = askModerationKey();
      if (!key) throw new Error("合言葉が違います");
      response = await send(key);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    await ensurePassedRoadsLayer(true);
    if (status) status.textContent = `保存しました（${eventStartLabel()} から後の通れた道を濃く表示）`;
  } catch (error) {
    if (status) status.textContent = `保存できませんでした（${error?.message || "接続エラー"}）`;
  }
});
document.addEventListener("click", event => {
  // 管理画面を開いたとき、いまの設定を入力欄に入れる
  if (!event.target.closest?.("#moderate-button, #moderate-reload")) return;
  const input = document.getElementById("event-start-input");
  if (input && passedEventStart && !input.value) input.value = toDateTimeLocal(passedEventStart);
});

// 地図のポップアップの「✏ 時刻・メモを直す」（運営）。道からずれた線を引き直すと記録時刻が引き直した時刻になるため、
// 実際の時刻とメモを上書きする。時刻を変えるとサーバーがその時刻の雨量を取り直す（2026-09-22）
document.addEventListener("click", async event => {
  const button = event.target.closest?.("[data-passed-edit]");
  if (!button) return;
  const id = button.dataset.passedEdit;
  const road = passedRoadsData.find(r => String(r.id) === id);
  if (!road) return;
  const endpoint = moderationEndpoint();
  const key = moderationKey();
  if (!endpoint || !key) return;
  window.RoadRecordEditor.open({
    road, endpoint, key,
    getKey: () => { try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {} return askModerationKey(); },
    onSaved: async () => { map.closePopup(); await ensurePassedRoadsLayer(true); focusPassedRoad(road.id); }
  });
});

// 地図のポップアップの「📐 線を直す（運営）」：送信済みの線を、なぞり画面と同じ操作（点を動かす・＋で足す）で直して PATCH する（2026-09-25 事業主指示B）
document.addEventListener("click", event => {
  const button = event.target.closest?.("[data-passed-reshape]");
  if (!button) return;
  const road = passedRoadsData.find(r => String(r.id) === button.dataset.passedReshape);
  if (!road || !Array.isArray(road.path) || road.path.length < 1) return;
  if (!moderationEndpoint() || !moderationKey()) return;
  // 押した吹き出しの場所を中心に開く（線全体へズームアウトすると、どこを直すのか分からなくなる。2026-09-25 事業主指摘）
  const center = map._popup?.getLatLng?.() || map.getCenter();
  map.closePopup();
  startCitizenRoadEdit(road, center);
});

// 吹き出しの「✏ この記録を直す」（記録した本人・24時間以内。2026-11-24）
document.addEventListener("click", event => {
  const button = event.target.closest?.("[data-passed-own-edit]");
  if (!button) return;
  const road = passedRoadsData.find(r => String(r.id) === button.dataset.passedOwnEdit);
  if (!road || !Array.isArray(road.path) || road.path.length < 1) return;
  const center = map._popup?.getLatLng?.() || map.getCenter();
  map.closePopup();
  startCitizenRoadEdit(road, center, true);
});

function startCitizenRoadEdit(road, center, owner = false) {
  startCitizenRoadDrawing(road.kind === "blocked" ? "blocked" : "passed");
  if (!citizenRoadDraft.active) return;
  const draft = citizenRoadDraft;
  draft.editId = String(road.id);
  draft.editOwner = owner;
  // 直している間は元の線を地図から隠す（番号付きの編集中の線と元の線が重なって見にくい。2026-11-25 事業主指摘）
  passedRoadHiddenWhileEditing = draft.editId;
  renderPassedRoadsLayer();
  draft.editPoint = road.path.length === 1;   // 地点1点の記録：点を動かすだけ（地図をタップしても点は増やさない。2026-09-25 事業主指示B）
  draft.points = road.path.map(p => [Number(p[0]), Number(p[1])]);
  document.getElementById("citizen-road-title").textContent = owner
    ? "✏ 自分の記録を直す（線・時刻・メモ）"
    : draft.editPoint ? "📍 位置を直す（運営）" : "📐 線を直す（運営）";
  const options = document.getElementById("citizen-road-options");
  const whenBox = document.getElementById("citizen-road-when-box");
  if (owner) {
    // 本人：時刻とメモを直せる。写真・SNSの出典は直せない（運営だけ）ので隠す
    document.getElementById("citizen-road-editor").dataset.edit = "owner";
    ["citizen-road-photo", "citizen-road-source"].forEach(id => { const label = document.getElementById(id)?.closest("label"); if (label) label.hidden = true; });
    document.querySelector("#citizen-road-editor .citizen-photo-warn")?.setAttribute("hidden", "");
    if (options) options.open = false;   // 開いておくとパネルが地図の半分を覆い、直す線が隠れる（メモは「メモ…」を押すと出る）
    document.getElementById("citizen-road-note").value = road.note || "";
    // いまの記録の時刻を入れておく（24時間より前で災害の期間内なら、その災害を選ぶ）
    const at = Date.parse(road.endedAt);
    const eventKey = Object.keys(CITIZEN_PAST_EVENTS).find(k => at >= Date.parse(CITIZEN_PAST_EVENTS[k].from) && at <= Date.parse(CITIZEN_PAST_EVENTS[k].to) + 59000);
    document.getElementById("citizen-road-when").value = Number.isFinite(at) && Date.now() - at > CITIZEN_WHEN_MAX_PAST_MS && eventKey ? eventKey : "custom";
    syncCitizenRoadWhen(Number.isFinite(at) ? new Date(at).toISOString() : undefined);
  } else {
    if (options) options.hidden = true;   // 時刻・メモ・写真は「✏ 時刻・メモを直す」で。ここでは線だけ
    if (whenBox) whenBox.hidden = true;
  }
  drawCitizenRoadPreview();
  if (draft.editPoint) map.setView(draft.points[0], Math.max(map.getZoom(), 17), { animate: false });
  const gaps = draft.editPoint || owner ? [] : citizenRoadGaps(draft.points);   // 線を2本に切る（✂）は運営だけ
  citizenRoadMessage(owner
    ? "点を指で動かす／点の間の「＋」で経過点を足す。下で時刻・メモも直せます。→ 「完了」で保存します。取消で元のままです。"
    : draft.editPoint
    ? "青い点を指で道路の上まで動かす → 「完了」で保存します（動かした位置のまま保存・道なりの補正はしません）。取消で元のままです。"
    : (gaps.length
      ? `⚠ 1km超 飛んでいる区間が${gaps.length}か所あります（${gaps.slice(0, 3).map(g => `${g.index + 1}→${g.index + 2}番 約${(g.meters / 1000).toFixed(1)}km`).join("・")}${gaps.length > 3 ? " ほか" : ""}）。その区間の「✂」を押すと線を2本に切れます。`
      : "点を指で動かす／点の間の「＋」で経過点を足す → 「完了」で保存します（動かした位置のまま保存・道なりの補正はしません）。取消で元のままです。"));
  // 全画面化（invalidateSize）のあとに、押した場所を中心に置く。ズームは今のまま（16未満なら16）
  const target = center ? L.latLng(center) : L.latLng(draft.points[Math.floor(draft.points.length / 2)]);
  setTimeout(() => {
    if (!draft.active) return;
    map.setView(target, Math.max(map.getZoom(), 16), { animate: false });
    // スマホでは記録のパネルが地図の下半分に重なり、直す線が隠れる。見えている上側の真ん中へ寄せる（2026-11-24）
    const mapRect = map.getContainer().getBoundingClientRect();
    const top = document.getElementById("citizen-road-editor").getBoundingClientRect().top;
    if (top > mapRect.top + 80 && top < mapRect.bottom) map.panBy([0, Math.round(mapRect.height / 2 - (top - mapRect.top) / 2)], { animate: false });
  }, 350);
}

// 地図のポップアップの「🗑 この記録を地図から伏せる」（通れた道・通れない道）
document.addEventListener("click", async event => {
  const button = event.target.closest?.("[data-passed-hide]");
  if (!button) return;
  if (!confirm("この記録を地図から伏せます。よろしいですか？（記録は消えず、「🗑 市民記録の管理」から戻せます）")) return;
  button.disabled = true;
  button.textContent = "伏せています…";
  map.closePopup();
  const result = await moderateRecord(button.dataset.passedHide, true);
  if (result !== true) alert(`伏せられませんでした（${result || "接続エラー"}）。もう一度線を押して試すか、「🗑 市民記録の管理」から操作してください。`);
});

async function loadKansuiModerationList() {
  const endpoint = String(APP_CONFIG.kansuiEndpoint || "").trim();
  const key = moderationKey();
  const box = document.getElementById("moderate-kansui-list");
  if (!box || !endpoint || !key) return;
  box.innerHTML = "<p>読み込み中…</p>";
  try {
    const response = await fetch(`${endpoint}?all=1`, { headers: { "x-moderation-key": key }, cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const hidden = (payload.roads || []).filter(road => road.hidden);
    if (!hidden.length) { box.innerHTML = "<p>伏せているみんつくの投稿はありません。地図の赤い線を押すと、ポップアップから伏せられます。</p>"; return; }
    box.innerHTML = hidden.map(road => {
      let meters = 0;
      for (let i = 1; i < road.path.length; i++) meters += L.latLng(road.path[i - 1]).distanceTo(L.latLng(road.path[i]));
      return `<div class="moderate-row is-hidden-row"><div><strong>🔴 みんつく</strong> 投稿 ${escapeHtml(formatDateTime(toDateTimeLocal(road.createdAt)) || "不明")}` +
        `<span class="moderate-meta">${road.path.length}点・約${(meters / 1000).toFixed(1)}km・伏せ済み</span></div>` +
        `<div class="moderate-row-buttons"><button type="button" data-kansui-restore="${escapeAttribute(String(road.id))}">戻す</button></div></div>`;
    }).join("");
  } catch (error) {
    box.innerHTML = `<p class="is-error">取得できません（${escapeHtml(error?.message || "接続エラー")}）</p>`;
  }
}

// 💬 利用者からの要望（2026-09-28）。一般には公開しないので、合言葉があるときだけ読める。
// 伏せたもの（いたずら・個人情報が書かれたもの）も薄く出し、戻せるようにする
async function loadFeedbackModerationList() {
  const endpoint = String(APP_CONFIG.feedbackEndpoint || "").trim();
  const key = moderationKey();
  const box = document.getElementById("moderate-feedback-list");
  if (!box || !endpoint || !key) return;
  box.innerHTML = "<p>読み込み中…</p>";
  try {
    const response = await fetch(`${endpoint}?all=1`, { headers: { "x-moderation-key": key }, cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const items = payload.items || [];
    if (!items.length) { box.innerHTML = "<p>まだ要望は届いていません。</p>"; return; }
    box.innerHTML = `<p class="moderate-meta">未対応 ${Number(payload.newCount) || 0}件／全${items.length}件（新しい順）</p>` + items.map(item => {
      const id = escapeAttribute(String(item.id));
      const state = item.hidden ? "伏せ済み" : item.status === "done" ? "対応済み" : "未対応";
      const place = Number.isFinite(item.lat) && Number.isFinite(item.lon)
        ? `<button type="button" data-feedback-lat="${item.lat}" data-feedback-lon="${item.lon}" data-feedback-zoom="${Number(item.zoom) || 15}">📍 送ったときの場所</button>`
        : "";
      const buttons = item.hidden
        ? `<button type="button" data-feedback-id="${id}" data-feedback-action="unhide">戻す</button>`
        : `${item.status === "done"
            ? `<button type="button" data-feedback-id="${id}" data-feedback-action="new">未対応に戻す</button>`
            : `<button type="button" data-feedback-id="${id}" data-feedback-action="done">対応済みにする</button>`}` +
          `<button type="button" data-feedback-id="${id}" data-feedback-action="hide">伏せる</button>`;
      return `<div class="moderate-row feedback-item${item.hidden ? " is-hidden" : item.status === "done" ? " is-done" : ""}"><div>` +
        `<strong>${escapeHtml(state)}</strong> ${escapeHtml(formatDateTime(toDateTimeLocal(item.createdAt)) || "")}` +
        `<span class="moderate-meta">端末 ${escapeHtml(item.device || "")}${item.appVersion ? `・版 ${escapeHtml(item.appVersion)}` : ""}</span>` +
        `<p class="feedback-body">${escapeHtml(item.body || "")}</p></div>` +
        `<div class="moderate-row-buttons">${place}${buttons}</div></div>`;
    }).join("");
  } catch (error) {
    box.innerHTML = `<p class="is-error">取得できません（${escapeHtml(error?.message || "接続エラー")}）</p>`;
  }
}

async function patchFeedback(id, change) {
  const endpoint = String(APP_CONFIG.feedbackEndpoint || "").trim();
  const key = moderationKey();
  if (!endpoint || !key) throw new Error("合言葉がありません");
  const response = await fetch(`${endpoint}?id=${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "x-moderation-key": key },
    body: JSON.stringify(change)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

async function moderateRecord(id, hide) {
  const endpoint = moderationEndpoint();
  const key = moderationKey();
  if (!endpoint || !key) return;
  const url = `${endpoint}?id=${encodeURIComponent(id)}&moderate=1${hide ? "" : "&restore=1"}`;
  try {
    let response = await fetch(url, { method: "DELETE", headers: { "x-moderation-key": key } });
    if (response.status === 403) {
      // 端末に保存した合言葉が違う。消して入れ直してもらい、1回だけやり直す
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      const retryKey = askModerationKey();
      if (!retryKey) throw new Error("合言葉が違います");
      response = await fetch(url, { method: "DELETE", headers: { "x-moderation-key": retryKey } });
      if (response.status === 403) {
        try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
        throw new Error("合言葉が違います");
      }
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await ensurePassedRoadsLayer(true); // 地図と一覧を取り直す
    await loadModerationList();
    return true;
  } catch (error) {
    setModerateStatus(`<p class="is-error">変更できません（${escapeHtml(error?.message || "接続エラー")}）</p>`);
    return error?.message || "接続エラー";
  }
}

// 市の避難情報の帯（2026-09-21）。運営が消すのは放送ごと。ほかの放送・新しい放送は出る
function setEvacModerateStatus(html) {
  const node = document.getElementById("moderate-evac");
  if (node) node.innerHTML = html;
}

async function loadEvacModeration() {
  const endpoint = APP_CONFIG.evacAlertEndpoint;
  if (!endpoint) { setEvacModerateStatus("<p>配信先が設定されていません。</p>"); return; }
  setEvacModerateStatus("<p>読み込み中…</p>");
  try {
    const response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    evacAlertPayload = await response.json();
    renderMapAlert();
    const alerts = Array.isArray(evacAlertPayload.alerts) ? evacAlertPayload.alerts : [];
    if (!alerts.length) {
      const why = { cancelled: "解除の放送がありました。", expired: "発令から24時間たちました。" }[evacAlertPayload.reason] || "発令中の避難情報はありません。";
      setEvacModerateStatus(`<p>いまは帯を出していません。${escapeHtml(why)}</p>`);
      return;
    }
    setEvacModerateStatus(alerts.map(alert => {
      const head = `${escapeHtml(evacAlertHead(alert))}（${escapeHtml(alert.publishedAt)} 放送）`;
      return alert.suppressed
        ? `<div class="moderate-row is-hidden-row"><div><strong>全員の画面から消しています</strong><br>${head}</div>
            <div class="moderate-row-buttons"><button type="button" data-evac-off="0" data-evac-published="${escapeAttribute(alert.publishedAt)}">帯に戻す</button></div></div>`
        : `<div class="moderate-row"><div><strong>全員の画面に出しています</strong><br>${head}</div>
            <div class="moderate-row-buttons"><button type="button" class="is-danger" data-evac-off="1" data-evac-published="${escapeAttribute(alert.publishedAt)}">全員の画面から消す</button></div></div>`;
    }).join(""));
  } catch (error) {
    setEvacModerateStatus(`<p class="is-error">状態を取得できません（${escapeHtml(error?.message || "接続エラー")}）</p>`);
  }
}

async function setEvacAlertOff(off, publishedAt) {
  const endpoint = APP_CONFIG.evacAlertEndpoint;
  const key = moderationKey() || askModerationKey();
  if (!endpoint || !key) return;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-moderation-key": key },
      body: JSON.stringify({ off, publishedAt })
    });
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      setEvacModerateStatus("<p class=\"is-error\">合言葉が違います。もう一度押して入れ直してください。</p>");
      return;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await loadEvacModeration();
  } catch (error) {
    setEvacModerateStatus(`<p class="is-error">変更できません（${escapeHtml(error?.message || "接続エラー")}）</p>`);
  }
}

function initModeration() {
  const modal = document.getElementById("moderate-modal");
  if (!modal) return;
  const open = () => { modal.hidden = false; loadEvacModeration(); loadModerationList().then(loadKansuiModerationList).then(loadSnsModerationList).then(loadFeedbackModerationList); };
  document.getElementById("moderate-button")?.addEventListener("click", open);
  document.getElementById("moderate-close")?.addEventListener("click", () => { modal.hidden = true; });
  document.getElementById("moderate-reload")?.addEventListener("click", loadModerationList);
  document.getElementById("moderate-forget")?.addEventListener("click", () => {
    try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
    setModerateStatus("<p>この端末から合言葉を消しました。</p>");
  });
  modal.addEventListener("click", async event => {
    if (event.target === modal) modal.hidden = true;
    const evacButton = event.target.closest?.("[data-evac-off]");
    if (evacButton) {
      const off = evacButton.dataset.evacOff === "1";
      if (off && !confirm("この放送の帯を、地図を見ている全員の画面から消します。よろしいですか？（ほかの放送や、新しい放送は出ます。あとで戻せます）")) return;
      await setEvacAlertOff(off, evacButton.dataset.evacPublished || "");
      return;
    }
    const restoreId = event.target.closest?.("[data-kansui-restore]")?.dataset.kansuiRestore;
    if (restoreId) {
      try { await moderateKansui(restoreId, false); } catch (error) { alert(`戻せませんでした（${error?.message || "接続エラー"}）`); }
      loadKansuiModerationList();
      return;
    }
    const focusId = event.target.closest?.("[data-moderate-focus]")?.dataset.moderateFocus;
    if (focusId) { modal.hidden = true; focusPassedRoad(focusId); return; }
    const snsFocusId = event.target.closest?.("[data-sns-focus]")?.dataset.snsFocus;
    if (snsFocusId) { modal.hidden = true; focusSnsRoad(snsFocusId); return; }
    // 💬 利用者からの要望：送ったときの地図の場所へ移る／対応済み・未対応・伏せる・戻す
    const feedbackFocus = event.target.closest?.("[data-feedback-lat]");
    if (feedbackFocus) {
      modal.hidden = true;
      map.setView([Number(feedbackFocus.dataset.feedbackLat), Number(feedbackFocus.dataset.feedbackLon)], Number(feedbackFocus.dataset.feedbackZoom) || 15);
      return;
    }
    const feedbackButton = event.target.closest?.("[data-feedback-id]");
    if (feedbackButton) {
      const action = feedbackButton.dataset.feedbackAction;
      if (action === "hide" && !confirm("この要望を一覧から伏せます。よろしいですか？（あとで戻せます）")) return;
      const change = { done: { status: "done" }, new: { status: "new" }, hide: { hidden: true }, unhide: { hidden: false } }[action];
      if (!change) return;
      try { await patchFeedback(feedbackButton.dataset.feedbackId, change); } catch (error) { alert(`変更できませんでした（${error?.message || "接続エラー"}）`); }
      loadFeedbackModerationList();
      return;
    }
    const button = event.target.closest?.("[data-moderate-id]");
    if (!button) return;
    const hide = button.dataset.moderateHide === "1";
    if (hide && !confirm("この記録を地図から伏せます。よろしいですか？（あとで戻せます）")) return;
    moderateRecord(button.dataset.moderateId, hide);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !modal.hidden) modal.hidden = true;
  });
}

// 地図の上端の凡例。色チップを押すとその表示を消せる。本日／過去の実績は記録の絞り込み。
// レイヤー一覧から操作されたときも syncMapLegend() で見た目をそろえる（2026-09-21）
function initMapLegend() {
  const legend = document.getElementById("map-legend");
  if (!legend) return;
  legend.addEventListener("click", event => {
    const chip = event.target.closest("[data-legend], [data-when], [data-kind]");
    if (!chip) return;
    const turnOn = chip.getAttribute("aria-pressed") !== "true";
    chip.setAttribute("aria-pressed", String(turnOn));
    if (chip.dataset.kind) {
      passedKindFilter[chip.dataset.kind] = turnOn;
      const box = document.querySelector('[data-overlay="passedRoads"]');
      if (turnOn && box && !box.checked) box.click(); // 層ごと OFF だったら ON にする（読み込みはそちらが持つ）
      // 赤（通れない道）は、みんつくへの投稿も同じ「通れない道」として一緒に出し入れする（2026-09-22）
      if (chip.dataset.kind === "blocked") {
        const kansuiBox = document.querySelector('[data-overlay="kansui"]');
        if (kansuiBox && kansuiBox.checked !== turnOn) kansuiBox.click();
      }
      renderPassedRoadsLayer();
      if (snsRoadsLoaded) renderSnsRoads();
      syncMapLegend();
      syncTogglePresets();   // 「見たいもの」の通れない道のみ／通れた道のみの「押された」表示も合わせる（2026-10-25）
      return;
    }
    if (chip.dataset.legend) {
      // レイヤーのチェック欄と同じ経路を通す（読み込みや描き直しはそちらが持っている）
      const box = document.querySelector(`[data-overlay="${chip.dataset.legend}"]`);
      if (box && box.checked !== turnOn) box.click();
      return;
    }
    recordWhenFilter[chip.dataset.when] = turnOn;
    renderKansuiLayer();
    renderPassedRoadsLayer();
    if (roadClosuresData) renderRoadClosures();
    if (snsRoadsLoaded) renderSnsRoads();
  });
  syncMapLegend();
  // 凡例は画面幅や期間のラベルで2〜3行に伸び縮みする。高さが変わるたびに、下に置く
  // ズームボタン・手賀沼の警告帯・状態表示を連動させる（2026-09-21：期間を指定すると
  // 凡例が3行目に回り込み、「⏱ 期間」が警告帯とズームボタンの裏に隠れて押せなくなっていた）
  const syncLegendHeight = () => {
    document.getElementById("map-pane")?.style.setProperty("--legend-h", `${legend.offsetHeight}px`);
    if (typeof placeRiverAlert === "function") placeRiverAlert();
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(syncLegendHeight).observe(legend);
  syncLegendHeight();

  // 凡例の続き（右に隠れているボタン）へ送る（2026-09-24「雨量ボタンの右が見えない」）
  const more = document.getElementById("legend-more");
  if (more) {
    const syncMore = () => {
      const rest = legend.scrollWidth - legend.clientWidth - legend.scrollLeft;
      more.hidden = rest < 8;
    };
    more.addEventListener("click", () => {
      // なめらか移動（behavior:"smooth"）が効かない環境があるので、値を直接入れる
      legend.scrollLeft = Math.min(legend.scrollWidth - legend.clientWidth, legend.scrollLeft + Math.round(legend.clientWidth * 0.8));
      syncMore();
    });
    legend.addEventListener("scroll", syncMore);
    window.addEventListener("resize", syncMore);
    if (typeof ResizeObserver === "function") new ResizeObserver(syncMore).observe(legend);
    syncMore();
  }

  // ポップアップが、地図の上に重ねている帯（凡例・手賀沼の警告・運休の表示）の裏に隠れないようにする。
  // Leaflet のポップアップは地図の面の中（z-index 400 の重なり）にあるため、外に重ねた帯より上には出せない。
  // 2026-09-21 夕：スマホで線を押すと、時刻の行がちょうど警告帯の裏に来て「押しても時間がわからない」状態だった。
  // 開いた時点で重なっていたら、その分だけ地図を下へずらす
  // Leaflet 自身の「はみ出したら地図をずらす」（autoPan）に、上の帯の分の余白を教える。
  // 自前で panBy すると Leaflet の autoPan と打ち消し合うので、余白を渡して Leaflet に任せる
  const coverBottomInMap = () => {
    const mapTop = document.getElementById("map")?.getBoundingClientRect().top ?? 0;
    const covers = ["map-legend", "river-alert", "map-status"]
      .map(id => document.getElementById(id))
      .filter(node => node && !node.hidden && node.offsetParent !== null && getComputedStyle(node).display !== "none");
    return Math.max(0, ...covers.map(node => node.getBoundingClientRect().bottom - mapTop));
  };
  // スマホ幅では、左上のズーム・現在地・道順のボタンの右へ吹き出しを逃がす（ボタンが吹き出しの文字に重なっていた・2026-12-22）
  const leftControlsRightInMap = () => {
    if (!window.matchMedia("(max-width: 820px)").matches) return 4;
    const mapLeft = document.getElementById("map")?.getBoundingClientRect().left ?? 0;
    const rights = [...document.querySelectorAll("#map .leaflet-top.leaflet-left .leaflet-control")]
      .filter(node => node.offsetParent !== null)
      .map(node => node.getBoundingClientRect().right - mapLeft);
    return Math.round(Math.max(4, ...rights));
  };
  // 左のボタンを避けた分だけ幅が足りなくなり、幅375px の画面で右端が約16px 切れていた（2026-12-23）。
  // 残りの幅に収まるよう、吹き出しの幅の上限を下げる。中身は作り直さない（popup.update() はボタンの動作や読み込み済みの表示を消す）
  const fitPopupWidth = (popup, left) => {
    const el = popup.getElement?.();
    const content = el?.querySelector(".leaflet-popup-content");
    if (!content || typeof popup._updateLayout !== "function") return;
    popup._baseMaxWidth ??= popup.options.maxWidth;
    const right = L.point(popup.options.autoPanPaddingBottomRight || popup.options.autoPanPadding).x;
    const frame = el.offsetWidth - content.offsetWidth;   // 吹き出しの枠と余白
    const room = map.getSize().x - left - right - frame;
    const next = window.matchMedia("(max-width: 820px)").matches ? Math.max(200, Math.min(popup._baseMaxWidth, room)) : popup._baseMaxWidth;
    if (next === popup.options.maxWidth) return;
    popup.options.maxWidth = next;
    popup._updateLayout();
    popup._updatePosition();
  };
  map.on("popupopen", event => {
    const popup = event.popup;
    setTimeout(() => {
      fitPopupWidth(popup, leftControlsRightInMap() + 6);
      popup.options.autoPanPaddingTopLeft = L.point(leftControlsRightInMap() + 6, Math.round(coverBottomInMap()) + 10);
      popup.options.autoPan = true;
      if (typeof popup._adjustPan === "function") popup._adjustPan();
    }, 30);
  });
}

function syncMapLegend() {
  document.querySelectorAll("#map-legend [data-legend]").forEach(chip => {
    const box = document.querySelector(`[data-overlay="${chip.dataset.legend}"]`);
    chip.setAttribute("aria-pressed", String(Boolean(box?.checked)));
  });
  const passedOn = Boolean(document.querySelector('[data-overlay="passedRoads"]')?.checked);
  const kansuiOn = Boolean(document.querySelector('[data-overlay="kansui"]')?.checked);
  let anyRoadKindOn = false;
  document.querySelectorAll("#map-legend [data-kind]").forEach(chip => {
    // 初期化の早い段階では passedKindFilter にまだ値が無い（後方で代入）ので、そのときは両方表示とみなす
    const own = passedOn && (passedKindFilter?.[chip.dataset.kind] ?? true);
    // 赤（通れない道）は、みんつくの層が出ていれば押された状態にする
    const pressed = chip.dataset.kind === "blocked" ? own || kansuiOn : own;
    if (pressed) anyRoadKindOn = true;
    chip.setAttribute("aria-pressed", String(pressed));
  });
  // 地図下の記録の帯（通れない・通れた道を追加）は、通れた道・通れない道のどちらかを出しているときだけ出す
  // （2026-10-16 事業主指示：「見たいもの」でどちらも選んでいないときは邪魔なので隠す）
  const quickBar = document.getElementById("quick-record-bar");
  if (quickBar && quickBar.hidden === anyRoadKindOn) {
    quickBar.hidden = !anyRoadKindOn;
    // 帯の分だけ上げていた県の規制の見出しを戻す（初期化の早い段階では未準備＝ReferenceError になるので握りつぶす）
    try { placePrefKiseiBadge(); } catch { /* 準備前 */ }
  }
}

function initPresets() {
  const bar = document.getElementById("preset-bar");
  if (!bar) return;
  bar.addEventListener("click", event => {
    const button = event.target.closest("[data-preset]");
    if (button) applyPreset(button.dataset.preset);
  });
}

// レイヤー説明の ⓘ 吹き出し。
// 左パネルは overflow:auto なので絶対配置だと切れる。吹き出しは position:fixed とし、
// ここでボタンの位置から座標を決める。吹き出しの上にカーソルがある間は閉じない
// （中のリンクを押せるようにするため）。
function initLayerTips() {
  const tips = Array.from(document.querySelectorAll(".tip"));
  if (!tips.length) return;
  let openTip = null;
  let closeTimer = null;
  let openedAt = 0;

  function place(tip) {
    const body = tip.querySelector(".tip-body");
    const btn = tip.querySelector(".tip-btn");
    if (!body || !btn) return;
    // 先に表示してから実寸を測る（display:none だと幅・高さが取れない）
    tip.classList.add("is-open");
    const r = btn.getBoundingClientRect();
    const b = body.getBoundingClientRect();
    const margin = 8;
    let left = r.right + margin;
    if (left + b.width > window.innerWidth - margin) left = Math.max(margin, r.left - b.width - margin);
    let top = r.top - 4;
    if (top + b.height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - margin - b.height);
    body.style.left = `${Math.round(left)}px`;
    body.style.top = `${Math.round(top)}px`;
  }

  function open(tip) {
    window.clearTimeout(closeTimer);
    if (openTip && openTip !== tip) openTip.classList.remove("is-open");
    openTip = tip;
    openedAt = Date.now();
    place(tip);
  }

  function scheduleClose() {
    window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(() => {
      if (openTip) openTip.classList.remove("is-open");
      openTip = null;
    }, 180);
  }

  tips.forEach(tip => {
    const btn = tip.querySelector(".tip-btn");
    if (!btn) return;
    tip.addEventListener("mouseenter", () => open(tip));
    tip.addEventListener("mouseleave", scheduleClose);
    btn.addEventListener("focus", () => open(tip));
    btn.addEventListener("blur", scheduleClose);
    // タッチ端末はホバーが無いので、タップで開閉する
    btn.addEventListener("click", event => {
      event.preventDefault();
      if (tip.classList.contains("is-open")) {
        tip.classList.remove("is-open");
        openTip = null;
      } else {
        open(tip);
      }
    });
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && openTip) {
      openTip.classList.remove("is-open");
      openTip = null;
    }
  });
  // スクロールすると位置がずれるので閉じる。
  // ただしスマホで ⓘ をタップした直後は、その操作自体がわずかなスクロールを起こして
  // 開いた瞬間に閉じてしまうため、開いてから400msは無視する。
  document.querySelectorAll(".side-panel").forEach(panel => {
    panel.addEventListener("scroll", () => {
      if (openTip && Date.now() - openedAt > 400) {
        openTip.classList.remove("is-open");
        openTip = null;
      }
    }, { passive: true });
  });
}

function applyPublicViewControls() {
  [
    "sns-collector-button", "add-point-button", "add-road-status-button", "map-click-button",
    "screenshot-button", "import-button", "export-csv-button", "export-geojson-button"
  ].forEach(id => {
    const control = document.getElementById(id);
    if (control) control.hidden = true;
  });
  document.querySelector(".admin-button")?.setAttribute("hidden", "");
  ["photo-queue", "location-queue", "search-log"].forEach(id => {
    const section = document.getElementById(id)?.closest(".panel-section");
    if (section) section.hidden = true;
  });
}

async function initOperatorSession(endpoint) {
  const status = document.getElementById("operator-status");
  try {
    const response = await fetch(endpoint, { credentials: "include", headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(response.status === 401 ? "LOGIN_REQUIRED" : `HTTP ${response.status}`);
    const session = await response.json();
    window.CBIDisasterOperator = session;
    const roleLabel = session.roleLabel || session.role || "登録利用者";
    status.textContent = `${session.displayName || "利用者"} / ${roleLabel}`;
    status.classList.add("is-connected");
    applyOperatorPermissions(session.permissions || {});
    await loadSharedRecords();
  } catch (error) {
    window.CBIDisasterOperator = null;
    status.textContent = error?.message === "LOGIN_REQUIRED" ? "CiDAOログインが必要" : "利用資格を確認できません";
    applyOperatorPermissions({ canEdit: false });
  }
}

function applyOperatorPermissions(permissions) {
  if (!APP_CONFIG.operatorSessionEndpoint) return;
  const canEdit = Boolean(permissions.canEdit || permissions.canCreate);
  [
    "sns-collector-button", "add-point-button", "add-road-status-button", "map-click-button",
    "screenshot-button", "import-button"
  ].forEach(id => {
    const control = document.getElementById(id);
    if (!control) return;
    control.disabled = !canEdit;
    if (!canEdit) control.title = "承認済みの自主防災組織利用者のみ操作できます";
  });
}

async function loadSharedRecords() {
  const endpoint = String(APP_CONFIG.sharedRecordsEndpoint || "").trim();
  if (!endpoint || !window.CBIDisasterOperator) return;
  const response = await fetch(endpoint, { credentials: "include", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`共有記録の取得に失敗しました (${response.status})`);
  const payload = await response.json();
  if (!Array.isArray(payload.records)) return;
  records = payload.records;
  selectedId = null;
  renderAll();
}

function initHelpGuide() {
  try {
    // 入口を出している間と、用途別の画面（?mode=）では、初回の使い方を自動で開かない（入口や全画面の地図を隠してしまうため）。
    // 入口の「使い方」から開ける（2026-10-24）。「まとめて見る」は従来どおり初回に開く
    if (document.body.dataset.view !== "all") return;
    if (!localStorage.getItem(GUIDE_SEEN_KEY)) {
      localStorage.setItem(GUIDE_SEEN_KEY, "true");
      document.getElementById("help-dialog").showModal();
    }
  } catch {}
}

function applyTrialRecordFromQuery() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("trial") !== "yawata") return;
  const id = "trial-yawata-palette";
  const incidentDate = getFormValue("incident-date") || todayJst();
  if (!records.some(record => record.id === id)) {
    records = [...records, {
      id,
      title: "やわたパレット・白金通り（市外試験ピン）",
      category: "other",
      locationName: "やわたパレット（市原市八幡1050-3）",
      lat: 35.536659,
      lng: 140.116455,
      locationStatus: "pinned",
      observedAt: `${incidentDate}T00:00`,
      incidentDate,
      sourceType: "web",
      sourceUrl: "https://prdurbanosichapp1.blob.core.windows.net/common-article/6973379d8dbe435020068490/2026_2_seikatujouhou_16-17_kouhouichihara_web.pdf",
      status: "unconfirmed",
      severity: "low",
      passability: "none",
      passabilityMode: "unknown",
      passabilityCheckedAt: "",
      photoStatus: "needs-photo",
      photoUrl: "",
      photoPrivacy: "internal",
      assignedTo: "市外試験",
      notes: "投稿語『八幡パレット』『白金通り』から検索した試験ピン。正式名称は『やわたパレット』。印西市外のため実運用データとは分離して扱う。",
      hazardFlags: { flood: false, inland: false, road: false, landslide: false },
      sourceText: "八幡パレットの白金通り",
      sourceComments: "",
      publicationStatus: "internal",
      publicLocationPrecision: "hidden",
      locationCandidateSource: "public-source-gsi",
      locationCandidateConfidence: 0.94,
      locationCandidateQuery: "千葉県市原市八幡1050-3",
      locationCandidateReason: "市原市広報の所在地と国土地理院地名検索の座標が一致",
      locationCandidateOutsideArea: true,
      locationSearchCheckedAt: nowLocalInput()
    }];
    persistRecords();
  }
  selectedId = PUBLIC_VIEW ? null : id;
  document.getElementById("show-all-dates").checked = true;
  setTimeout(() => {
    if (!PUBLIC_VIEW) map.setView([35.536659, 140.116455], 15);
    renderAll();
    document.getElementById("map-status").textContent = PUBLIC_VIEW
      ? "一般公開用の参考表示です。公開承認済みの情報だけを表示しています。"
      : "市外試験ピン『やわたパレット』を表示しています。";
  }, 250);
}

function openHelpDialog() {
  document.getElementById("help-dialog").showModal();
}

function openOfficialLinksDialog() {
  document.getElementById("official-links-dialog").showModal();
}

function startFromHelp() {
  document.getElementById("help-dialog").close();
  openCollectorDialog();
}

function openCollectorDialog() {
  const incidentDate = getFormValue("incident-date") || dateStamp().replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3");
  setFormValue("collector-since", `${incidentDate}T00:00`);
  setFormValue("collector-until", `${incidentDate}T23:59`);
  setFormValue("collector-operator", loadOperator());
  setFormValue("collector-post-url", "");
  setFormValue("collector-post-text", "");
  setFormValue("collector-comments", "");
  setFormValue("collector-post-time", "");
  setFormValue("collector-location-note", "");
  collectorLocationCandidate = null;
  document.getElementById("collector-location-candidate-status").textContent = "候補未選択";
  document.getElementById("collector-link-status").textContent = "";
  apiResultItems = [];
  renderApiResults();
  updateCollectorPlatformHelp();
  document.getElementById("sns-collector-dialog").showModal();
}

function updateCollectorPlatformHelp() {
  const platform = getFormValue("collector-platform");
  const label = platformLabels[platform] || "SNS";
  const mode = getCollectorSearchMode();
  document.getElementById("open-social-search-button").textContent = `${label}で検索を開く`;
  document.getElementById("platform-help").textContent = `${label}の検索画面を新しいタブで開きます。検索語もコピーします。`;
  const messages = {
    instagram: "ハッシュタグなしのキーワードでも検索できます。本文等が候補になりますが、複数語の厳密なAND・完全一致は保証されません。",
    threads: "投稿本文をキーワード検索できます。複数語は絞り込みに使えますが、厳密なAND・完全一致は保証されません。",
    x: mode === "phrase"
      ? "Xは引用符付きの完全一致検索を開きます。ログイン後は高度な検索で期間も絞れます。"
      : "Xは半角スペースで区切った語を、すべて含む投稿として検索できます。",
    "yahoo-realtime": "本文中のキーワードを検索できます。複数語は絞り込みに使えますが、検索サービス側の順位付けがあります。",
    web: "Web検索を利用します。完全一致では引用符を付けて検索します。"
  };
  document.getElementById("search-capability-note").textContent = messages[platform] || messages.web;
}

async function pasteSocialLink() {
  const status = document.getElementById("collector-link-status");
  try {
    const text = await navigator.clipboard.readText();
    const url = extractFirstHttpUrl(text);
    if (!url) throw new Error("URL_NOT_FOUND");
    setFormValue("collector-post-url", url);
    syncCollectorPlatformFromUrl();
    status.textContent = "共有リンクを貼り付けました。";
  } catch (error) {
    status.textContent = error?.message === "URL_NOT_FOUND"
      ? "クリップボードに投稿URLが見つかりません。URL欄へ直接貼り付けてください。"
      : "自動貼り付けが許可されませんでした。URL欄を選び、Ctrl + Vで貼り付けてください。";
    document.getElementById("collector-post-url").focus();
  }
}

function extractFirstHttpUrl(value) {
  const match = String(value || "").match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0].replace(/[)\]}>。、，．]+$/, "") : "";
}

function syncCollectorPlatformFromUrl() {
  const platform = detectPlatformFromUrl(getFormValue("collector-post-url"));
  if (platform && platform !== "web") setFormValue("collector-platform", platform);
  updateCollectorPlatformHelp();
}

function registerSocialLink() {
  const sourceUrl = getFormValue("collector-post-url");
  if (!isHttpUrl(sourceUrl)) {
    alert("Instagramなどの投稿URLを入力してください。");
    return;
  }
  const platform = detectPlatformFromUrl(sourceUrl) || getFormValue("collector-platform") || "other";
  const operator = getFormValue("collector-operator") || loadOperator();
  const checkedAt = nowLocalInput();
  const sourceText = getFormValue("collector-post-text").trim();
  const sourceComments = getFormValue("collector-comments").trim();
  const locationNote = getFormValue("collector-location-note").trim();
  const postTime = parseCollectorPostTime(getFormValue("collector-post-time"), checkedAt);
  const metadata = parseSocialUrlMetadata(sourceUrl);
  const existing = records.find(record => canonicalUrl(record.sourceUrl) === canonicalUrl(sourceUrl));
  if (existing) {
    document.getElementById("sns-collector-dialog").close();
    selectRecord(existing.id, false);
    document.getElementById("map-status").textContent = "この投稿リンクはすでに登録されています。";
    return;
  }
  const record = {
    id: `rec-${Date.now()}`,
    title: sourceText ? truncateText(sourceText, 72) : `${platformLabels[platform] || "SNS"}投稿（場所確認待ち）`,
    category: inferCategory(sourceText),
    locationName: collectorLocationCandidate?.title || locationNote || "場所未特定",
    lat: collectorLocationCandidate?.lat ?? null,
    lng: collectorLocationCandidate?.lng ?? null,
    locationStatus: collectorLocationCandidate ? "pinned" : "unknown",
    observedAt: postTime.observedAt,
    incidentDate: getFormValue("incident-date"),
    sourceType: "sns",
    sourceUrl,
    status: "unconfirmed",
    severity: "medium",
    passability: inferPassability(sourceText),
    passabilityMode: "unknown",
    passabilityCheckedAt: postTime.observedAt || checkedAt,
    photoStatus: "needs-photo",
    photoUrl: "",
    photoPrivacy: "internal",
    assignedTo: collectorLocationCandidate ? "位置・内容確認待ち" : "場所確認待ち",
    notes: collectorLocationCandidate
      ? `本文・コメントから採用した場所候補: ${collectorLocationCandidate.title}。${collectorLocationCandidate.outsideInzai ? "印西市外候補。" : ""}候補の緯度経度でピン設定済み。公開前に位置と根拠を確認する。`
      : locationNote
        ? `場所の手掛かり: ${locationNote}。位置を投稿者または別資料で確認後、地図へピンを設定する。`
      : "SNS投稿リンクから登録。投稿者へ撮影場所を確認後、地図へピンを設定する。",
    hazardFlags: { flood: false, inland: false, road: false, landslide: false },
    evidencePlatform: platform,
    evidenceQuery: getFormValue("collector-query"),
    evidenceOperator: operator,
    evidenceCheckedAt: checkedAt,
    evidenceRelativeTime: postTime.label,
    observedAtDerived: postTime.derived,
    sourceText,
    sourceComments,
    evidenceOcrText: "",
    evidenceImage: "",
    externalId: metadata.externalId,
    sourceUsername: metadata.sourceUsername,
    publicationStatus: "internal",
    publicLocationPrecision: "hidden",
    locationCandidateSource: collectorLocationCandidate?.source || "",
    locationCandidateConfidence: collectorLocationCandidate?.confidence ?? null,
    locationCandidateQuery: collectorLocationCandidate?.query || "",
    locationCandidateReason: collectorLocationCandidate?.reason || "",
    locationCandidateOutsideArea: Boolean(collectorLocationCandidate?.outsideInzai),
    locationSearchCheckedAt: collectorLocationCandidate ? checkedAt : ""
  };
  saveOperator(operator);
  records = [...records, record];
  selectedId = record.id;
  persistRecords();
  logSearch({ platform, query: sourceUrl, operator, checkedAt, method: "link", resultCount: 1 });
  document.getElementById("sns-collector-dialog").close();
  renderAll();
  document.getElementById("map-status").textContent = matchesIncidentDate(record)
    ? "投稿リンクを登録しました。場所が不明な場合は「場所を質問（コメント / DM）」を使います。"
    : "投稿リンクを台帳へ保存しましたが、対象日外のため地図には表示していません。「過去記録も表示」で確認できます。";
}

function detectPlatformFromUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    if (host.includes("instagram.com")) return "instagram";
    if (host.includes("threads.net") || host.includes("threads.com")) return "threads";
    if (host === "x.com" || host.endsWith(".x.com") || host.includes("twitter.com")) return "x";
    if (host.includes("facebook.com") || host === "fb.watch") return "facebook";
    if (host.includes("tiktok.com")) return "tiktok";
    if (host.includes("youtube.com") || host === "youtu.be") return "youtube";
    return "web";
  } catch {
    return "";
  }
}

function getRecordPlatform(record) {
  if (!record) return "";
  const platform = record.evidencePlatform || detectPlatformFromUrl(record.sourceUrl);
  if (!platform || platform === "web" || platform === "other") return "";
  return platform;
}

function parseSocialUrlMetadata(value) {
  try {
    const url = new URL(value);
    const path = url.pathname;
    const instagram = path.match(/^\/(?:p|reel|reels|tv)\/([^/?#]+)/i);
    if (instagram) return { externalId: instagram[1], sourceUsername: "" };
    const threads = path.match(/^\/@([^/]+)\/post\/([^/?#]+)/i);
    if (threads) return { externalId: threads[2], sourceUsername: threads[1] };
    const x = path.match(/^\/([^/]+)\/status\/([^/?#]+)/i);
    if (x) return { externalId: x[2], sourceUsername: x[1] };
  } catch {}
  return { externalId: "", sourceUsername: "" };
}

function parseCollectorPostTime(value, checkedAt) {
  const text = String(value || "").trim();
  if (!text) return { label: "", observedAt: "", derived: false };
  const relative = deriveObservedAtFromRelativeText(text, checkedAt);
  if (relative) return { ...relative, derived: true };
  const normalized = text
    .normalize("NFKC")
    .replace(/[年\/\.]/g, "-")
    .replace(/月/g, "-")
    .replace(/日/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!match) return { label: text, observedAt: "", derived: false };
  const [, year, month, day, hour = "00", minute = "00"] = match;
  const observedAt = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T${hour.padStart(2, "0")}:${minute}`;
  return Number.isNaN(new Date(observedAt).getTime())
    ? { label: text, observedAt: "", derived: false }
    : { label: "", observedAt, derived: false };
}

function getCollectorSearchMode() {
  return document.querySelector('[name="collector-search-mode"]:checked')?.value || "keywords";
}

function openSocialSearch() {
  const platform = getFormValue("collector-platform");
  const query = getFormValue("collector-query");
  const operator = getFormValue("collector-operator");
  if (!query) {
    alert("検索語を入力してください。");
    return;
  }
  saveOperator(operator);
  const mode = getCollectorSearchMode();
  const effectiveQuery = buildSearchQuery(platform, query, mode);
  const url = buildSocialSearchUrl(platform, effectiveQuery);
  navigator.clipboard?.writeText(effectiveQuery).catch(() => {});
  const opened = window.open(url, "_blank");
  if (opened) opened.opener = null;
  else {
    alert("検索画面を開けませんでした。ポップアップの許可を確認してください。");
    appendSystemWorkLog("SNS検索画面", "blocked", "検索画面のポップアップを開けませんでした。", "ブラウザのポップアップ許可を確認する");
  }
  logSearch({ platform, query, operator, checkedAt: nowLocalInput(), method: "manual-search", resultCount: "-" });
}

function collectorToScreenshot() {
  const platform = getFormValue("collector-platform");
  const query = getFormValue("collector-query");
  const operator = getFormValue("collector-operator");
  saveOperator(operator);
  document.getElementById("sns-collector-dialog").close();
  openScreenshotDialog({ platform, query, operator, checkedAt: nowLocalInput() });
  captureScreen();
}

function buildSearchQuery(platform, query, mode) {
  const clean = String(query || "").trim().replace(/\s+/g, " ");
  if (mode === "phrase" && (platform === "x" || platform === "web" || platform === "yahoo-realtime")) {
    return `"${clean.replace(/^"|"$/g, "")}"`;
  }
  return clean;
}

function buildSocialSearchUrl(platform, query) {
  const encoded = encodeURIComponent(query);
  if (platform === "instagram") {
    const tag = query.trim().replace(/^#/, "");
    if (query.trim().startsWith("#") && /^[^\s#]+$/.test(tag)) return `https://www.instagram.com/explore/tags/${encodeURIComponent(tag)}/`;
    return `https://www.instagram.com/explore/search/keyword/?q=${encoded}`;
  }
  if (platform === "threads") return `https://www.threads.net/search?q=${encoded}&serp_type=default`;
  if (platform === "bluesky") return `https://bsky.app/search?q=${encoded}`;
  if (platform === "facebook") return `https://www.facebook.com/search/posts/?q=${encoded}`;
  if (platform === "x") return `https://x.com/search?q=${encoded}&src=typed_query&f=live`;
  if (platform === "yahoo-realtime") return `https://search.yahoo.co.jp/realtime/search?p=${encoded}`;
  return `https://www.google.com/search?q=${encodeURIComponent(`${query} 印西市 災害`)}`;
}

async function searchViaBridge() {
  const endpoint = String(APP_CONFIG.snsSearchEndpoint || "").trim();
  if (!endpoint) return;
  const platform = getFormValue("collector-platform");
  const query = getFormValue("collector-query");
  const operator = getFormValue("collector-operator");
  if (!query) {
    alert("検索語を入力してください。");
    return;
  }
  const button = document.getElementById("api-search-button");
  const results = document.getElementById("api-results");
  button.disabled = true;
  results.innerHTML = '<div class="detail-empty">連携APIを検索中です...</div>';
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform,
        query,
        since: getFormValue("collector-since"),
        until: getFormValue("collector-until")
      })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    consumeSnsPayload(payload, platform, "api");
    saveOperator(operator);
    logSearch({ platform, query, operator, checkedAt: nowLocalInput(), method: "api", resultCount: apiResultItems.length });
  } catch (error) {
    results.innerHTML = '<div class="duplicate-warning"><strong>連携APIから取得できませんでした</strong>検索画面・スクショ、またはJSON取込を利用してください。</div>';
    appendSystemWorkLog("SNS連携API", "blocked", `連携APIから取得できませんでした: ${error?.message || "不明なエラー"}`, "API設定、権限、レスポンス形式を確認する");
  } finally {
    button.disabled = false;
  }
}

function parseSnsJsonInput() {
  const text = getFormValue("sns-json-input");
  if (!text) return;
  try {
    const payload = JSON.parse(text);
    const platform = getFormValue("collector-platform");
    consumeSnsPayload(payload, platform, "json");
    logSearch({
      platform,
      query: getFormValue("collector-query"),
      operator: getFormValue("collector-operator"),
      checkedAt: nowLocalInput(),
      method: "json",
      resultCount: apiResultItems.length
    });
  } catch {
    alert("JSONの形式を確認してください。");
  }
}

function consumeSnsPayload(payload, fallbackPlatform, method) {
  const source = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.items)
      ? payload.items
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.results)
          ? payload.results
          : [];
  apiResultItems = source.map(item => normalizeSnsItem(item, fallbackPlatform)).filter(Boolean);
  renderApiResults();
  if (!apiResultItems.length && method === "host") return [];
  return apiResultItems.map(item => ({ ...item }));
}

function normalizeSnsItem(item, fallbackPlatform) {
  if (!item || typeof item !== "object") return null;
  const text = String(item.text || item.caption || item.description || item.title || "").trim();
  const permalink = String(item.permalink || item.url || item.link || "").trim();
  const mediaUrl = String(item.mediaUrl || item.media_url || item.thumbnailUrl || item.thumbnail_url || "").trim();
  const coordinates = item.coordinates || item.location || {};
  const lat = Number(item.lat ?? item.latitude ?? coordinates.lat ?? coordinates.latitude);
  const lng = Number(item.lng ?? item.longitude ?? coordinates.lng ?? coordinates.longitude);
  return {
    externalId: String(item.externalId || item.id || item.shortcode || ""),
    platform: String(item.platform || fallbackPlatform || "web"),
    text,
    permalink,
    mediaUrl,
    timestamp: String(item.timestamp || item.createdAt || item.created_at || ""),
    username: String(item.username || item.owner?.username || ""),
    commentsText: Array.isArray(item.comments)
      ? item.comments.map(comment => typeof comment === "string" ? comment : comment?.text || "").filter(Boolean).join("\n")
      : String(item.commentsText || item.comments_text || item.commentText || ""),
    locationName: String(item.locationName || item.location_name || coordinates.name || ""),
    query: String(item.query || item.matchedQuery || item.matched_query || ""),
    discoveredAt: String(item.discoveredAt || item.discovered_at || ""),
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null
  };
}

function renderApiResults() {
  const node = document.getElementById("api-results");
  if (!apiResultItems.length) {
    node.innerHTML = '<div class="detail-empty">APIまたはJSONの検索結果はまだありません。</div>';
    return;
  }
  node.innerHTML = apiResultItems.map((item, index) => {
    const duplicate = findExactDuplicate(item);
    return `
      <article class="api-result">
        <div>
          <h3>${escapeHtml(truncateText(item.text || "本文なし", 92))}</h3>
          <p class="result-meta">
            <span>${escapeHtml(platformLabels[item.platform] || item.platform)}</span>
            <span>${escapeHtml(item.username ? `@${item.username}` : "投稿者不明")}</span>
            <span>${escapeHtml(formatDateTime(toDateTimeLocal(item.timestamp)))}</span>
          </p>
          ${item.permalink ? `<p><a href="${escapeAttribute(item.permalink)}" target="_blank" rel="noreferrer">元投稿を開く</a></p>` : ""}
        </div>
        <button class="tool-button ${duplicate ? "" : "primary"}" type="button" data-api-index="${index}" ${duplicate ? "disabled" : ""}>
          ${duplicate ? "登録済" : "候補に追加"}
        </button>
      </article>`;
  }).join("");
}

function handleApiResultAction(event) {
  const button = event.target.closest("[data-api-index]");
  if (!button) return;
  addApiResultAsRecord(apiResultItems[Number(button.dataset.apiIndex)]);
}

function addApiResultAsRecord(item, options = {}) {
  if (!item) return;
  const duplicate = findExactDuplicate(item);
  if (duplicate) {
    selectRecord(duplicate.id, true);
    return;
  }
  const operator = getFormValue("collector-operator") || loadOperator();
  const apiHasLocation = Number.isFinite(item.lat) && Number.isFinite(item.lng);
  const record = {
    id: `rec-${Date.now()}`,
    title: truncateText(item.text || `${platformLabels[item.platform] || "SNS"}投稿候補`, 72),
    category: inferCategory(item.text),
    locationName: item.locationName || "場所未特定",
    lat: apiHasLocation ? item.lat : null,
    lng: apiHasLocation ? item.lng : null,
    locationStatus: apiHasLocation ? "pinned" : "unknown",
    observedAt: toDateTimeLocal(item.timestamp) || nowLocalInput(),
    incidentDate: getFormValue("incident-date"),
    sourceType: item.platform === "web" ? "web" : "sns",
    sourceUrl: item.permalink,
    status: "unconfirmed",
    severity: "medium",
    passability: inferPassability(item.text),
    passabilityMode: "unknown",
    passabilityCheckedAt: toDateTimeLocal(item.timestamp) || nowLocalInput(),
    photoStatus: item.mediaUrl ? "has-photo" : "needs-photo",
    photoUrl: item.mediaUrl,
    photoPrivacy: "internal",
    assignedTo: apiHasLocation ? "投稿位置情報の確認待ち" : "場所確認待ち",
    notes: "公式APIまたは連携JSONから登録。位置・内容・写真の真正性は未確認。",
    hazardFlags: { flood: false, inland: false, road: false, landslide: false },
    evidencePlatform: item.platform,
    evidenceQuery: options.query || item.query || getFormValue("collector-query"),
    evidenceOperator: operator,
    evidenceCheckedAt: nowLocalInput(),
    sourceText: item.text,
    sourceComments: item.commentsText || "",
    evidenceOcrText: item.text,
    evidenceImage: "",
    externalId: item.externalId,
    sourceUsername: item.username,
    publicationStatus: "internal",
    publicLocationPrecision: "hidden",
    locationCandidateSource: apiHasLocation ? "platform-location" : "",
    locationCandidateConfidence: apiHasLocation ? 0.9 : null,
    locationCandidateQuery: apiHasLocation ? "投稿API位置情報" : "",
    locationCandidateReason: apiHasLocation ? "投稿APIまたは連携JSONに緯度経度が含まれていました" : "",
    locationCandidateOutsideArea: apiHasLocation ? !INZAI_BOUNDS.contains([item.lat, item.lng]) : false,
    locationSearchCheckedAt: apiHasLocation ? nowLocalInput() : ""
  };
  records = [...records, record];
  selectedId = record.id;
  persistRecords();
  renderAll();
  renderApiResults();
  if (!options.keepOpen) document.getElementById("sns-collector-dialog").close();
  document.getElementById("map-status").textContent = apiHasLocation
    ? "投稿の場所候補を取得しました。地図上でピン位置を確認してください。"
    : "投稿を登録しました。本文の地名から場所を探しています…";
  ensureRecordsOverlayOn();
  if (!apiHasLocation) autoLocateRecordFromText(record.id, item);
}

// 本文から目印語（駅・橋・交差点・学校・公民館…）を拾い、その語だけで地理院の地名検索に掛ける。
// 結果の名前に目印語が含まれるものだけ採り、市域の周辺（±0.15度）に無いものは捨てる
const LANDMARK_TERM = /[一-龯々ヶケぁ-んァ-ヶーA-Za-z0-9]{2,20}(?:駅|大橋|橋|交差点|インター|公園|小学校|中学校|高校|学校|公民館|会館|病院|センター|神社|郵便局|モール|工業団地|団地)/g;
async function findLandmarkCandidates(text) {
  const source = String(text || "").normalize("NFKC");
  const terms = [...new Set((source.match(LANDMARK_TERM) || []).map(t => t.replace(/^(?:の|は|が|で|を|に|へ|と|も|から|まで)+/, "")).filter(t => t.length >= 3))].slice(0, 4);
  const around = INZAI_BOUNDS.pad(0.5);
  const out = [];
  for (const term of terms) {
    try {
      const response = await fetch(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(term)}`);
      if (!response.ok) continue;
      const results = await response.json();
      if (!Array.isArray(results)) continue;
      for (const result of results.slice(0, 5)) {
        const title = String(result?.properties?.title || "");
        const coordinates = result?.geometry?.coordinates;
        if (!title.includes(term) || !Array.isArray(coordinates) || coordinates.length < 2) continue;
        const lat = Number(coordinates[1]), lng = Number(coordinates[0]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !around.contains([lat, lng])) continue;
        out.push({ title, address: title, lat, lng, query: term, source: "gsi-landmark", confidence: 0.7,
          reason: `本文の目印「${term}」を地理院の地名検索で探しました`, sourceUrl: "https://maps.gsi.go.jp/",
          outsideInzai: !INZAI_BOUNDS.contains([lat, lng]), autoPin: false });
        break;
      }
    } catch {}
  }
  return out.sort((a, b) => (a.outsideInzai === b.outsideInzai ? 0 : a.outsideInzai ? 1 : -1));
}

// 「被害・確認候補」レイヤーは既定オフなので、登録した記録が見えるようにオンにする（2026-09-25 事業主指示B）
function ensureRecordsOverlayOn() {
  const overlayBox = document.querySelector('[data-overlay="records"]');
  if (overlayBox && !overlayBox.checked) { overlayBox.checked = true; toggleOverlay("records", true); }
}

// 登録した投稿の本文から地名を探し、見つかれば「場所判明・ピン未設定」として仮に置く（2026-09-25 事業主指示B）。
// 検索は「場所候補を探す」ダイアログと同じ地理院の地名検索。確定は運営が一覧の「場所候補を地図で確認してピン」で行う。
async function autoLocateRecordFromText(recordId, item) {
  const status = document.getElementById("map-status");
  let candidates = [];
  try {
    // 目印語（駅・橋・交差点・学校…）はそのまま検索する。「千葉県印西市印西牧の原駅」のように市名を前に付けると
    // 地理院の検索が「千葉県印西市」という広すぎる結果を返して捨てられ、候補が0件になった（2026-09-25 本番で確認）
    const landmark = await findLandmarkCandidates(`${item?.text || ""}\n${item?.commentsText || ""}`);
    const free = await findFreeLocationCandidates({ postText: item?.text || "", commentsText: item?.commentsText || "", hint: item?.locationName || "" });
    candidates = [...landmark, ...free];
  } catch {}
  const record = records.find(r => r.id === recordId);
  if (!record || hasCoordinates(record) || getLocationStatus(record) !== "unknown") return;
  const best = candidates.find(c => !c.outsideInzai) || null;
  if (!best) {
    if (status) status.textContent = "投稿を登録しました。本文から場所を特定できませんでした。一覧から場所を探すか、投稿者へ確認してください。";
    return;
  }
  Object.assign(record, {
    lat: best.lat,
    lng: best.lng,
    locationName: best.title,
    locationStatus: "identified",
    assignedTo: "仮置きの場所を運営が確認",
    locationCandidateSource: best.source,
    locationCandidateConfidence: best.confidence,
    locationCandidateQuery: best.query,
    locationCandidateReason: `${best.reason}（登録時に自動で仮置き）`,
    locationCandidateOutsideArea: best.outsideInzai,
    locationSearchCheckedAt: nowLocalInput()
  });
  persistRecords();
  renderAll();
  if (status) status.textContent = `本文の地名「${best.title}」に仮に置きました。地図の点線のピンです。場所を確かめて「場所候補を地図で確認してピン」で確定してください。`;
}

function findExactDuplicate(item) {
  const url = canonicalUrl(item.permalink);
  return records.find(record =>
    (item.externalId && record.externalId && item.externalId === record.externalId) ||
    (url && canonicalUrl(record.sourceUrl) === url)
  );
}

function inferCategory(text) {
  const value = String(text || "");
  if (/助けて|救助|閉じ込め|生き埋め|安否確認|動けない|取り残され/.test(value)) return "rescue_request";
  if (/地震|揺れ|震度|倒壊|落下物/.test(value)) return "earthquake_damage";
  if (/冠水|アンダーパス|道路.*水/.test(value)) return "road_flood";
  if (/浸水|床上|床下/.test(value)) return "inundation";
  if (/河川|川.*増水|氾濫/.test(value)) return "river";
  if (/崖|土砂|土石流|地すべり/.test(value)) return "landslide";
  if (/通行止|通れない|通行不能|通行規制|通行再開|通れた|走行不能|走行可能|渋滞/.test(value)) return "traffic";
  if (/停電|断水|通信障害/.test(value)) return "lifeline";
  if (/避難所|避難場所/.test(value)) return "shelter";
  return "other";
}

function inferPassability(text) {
  const value = String(text || "");
  if (/通行止|通行禁止|進入禁止|閉鎖/.test(value)) return "closed";
  if (/通れない|通行不能|走行不能|進入不可|立ち往生/.test(value)) return "impassable";
  if (/片側交互|車線規制|通行規制|徐行/.test(value)) return "restricted";
  if (/通行再開|規制解除|開通/.test(value)) return "reopened";
  if (/通れた|通行できた|走行できた|走行可能/.test(value)) return "passed";
  return "none";
}

function deriveObservedAtFromRelativeText(text, referenceValue) {
  const source = String(text || "").normalize("NFKC");
  const reference = new Date(referenceValue || Date.now());
  if (Number.isNaN(reference.getTime())) return null;

  const japaneseMatch = source.match(/(?:約\s*)?(\d+)\s*(秒|分|時間|日|週間)前/);
  if (japaneseMatch) {
    const amount = Number(japaneseMatch[1]);
    const unitMs = {
      秒: 1000,
      分: 60 * 1000,
      時間: 60 * 60 * 1000,
      日: 24 * 60 * 60 * 1000,
      週間: 7 * 24 * 60 * 60 * 1000
    }[japaneseMatch[2]];
    return {
      label: japaneseMatch[0].replace(/\s+/g, ""),
      observedAt: toDateTimeLocal(new Date(reference.getTime() - amount * unitMs).toISOString())
    };
  }

  const englishMatch = source.match(/\b(\d+)\s*(s|m|h|d|w)\b/i);
  if (englishMatch) {
    const amount = Number(englishMatch[1]);
    const unitMs = {
      s: 1000,
      m: 60 * 1000,
      h: 60 * 60 * 1000,
      d: 24 * 60 * 60 * 1000,
      w: 7 * 24 * 60 * 60 * 1000
    }[englishMatch[2].toLowerCase()];
    return {
      label: englishMatch[0],
      observedAt: toDateTimeLocal(new Date(reference.getTime() - amount * unitMs).toISOString())
    };
  }

  if (/たった今/.test(source)) {
    return { label: "たった今", observedAt: toDateTimeLocal(reference.toISOString()) };
  }
  if (/昨日/.test(source)) {
    return {
      label: "昨日",
      observedAt: toDateTimeLocal(new Date(reference.getTime() - 24 * 60 * 60 * 1000).toISOString())
    };
  }
  return null;
}

async function suggestLocationFromOcr(text) {
  const candidates = await findFreeLocationCandidates({ postText: text, commentsText: "", hint: "" });
  return candidates.find(candidate => !candidate.outsideInzai) || candidates[0] || null;
}

function openLocationSearchDialog(options = {}) {
  const source = options.source || "collector";
  const recordId = options.recordId || (source === "record-form" ? getFormValue("record-id") : null);
  const record = recordId ? records.find(item => item.id === recordId) : null;
  const values = source === "collector"
    ? {
        postText: getFormValue("collector-post-text"),
        commentsText: getFormValue("collector-comments"),
        hint: getFormValue("collector-location-note")
      }
    : source === "record-form"
      ? {
          postText: getFormValue("record-source-text"),
          commentsText: getFormValue("record-source-comments"),
          hint: getFormValue("record-location")
        }
      : {
          postText: record?.sourceText || record?.evidenceOcrText || "",
          commentsText: record?.sourceComments || record?.locationAnswerNote || "",
          hint: record?.locationName && !["場所未特定", "位置未確定"].includes(record.locationName) ? record.locationName : ""
        };
  locationSearchContext = { source, recordId, candidates: [] };
  setFormValue("location-search-post-text", values.postText);
  setFormValue("location-search-comments", values.commentsText);
  setFormValue("location-search-hint", values.hint);
  document.getElementById("location-search-status").textContent = "無料候補検索から始めてください。「この候補を使う」を押すと、その緯度経度でピンを設定します。";
  renderLocationCandidates();
  updateLocationWebSearchLink();
  document.getElementById("location-search-dialog").showModal();
}

function getLocationSearchInput() {
  return {
    postText: getFormValue("location-search-post-text"),
    commentsText: getFormValue("location-search-comments"),
    hint: getFormValue("location-search-hint")
  };
}

function updateLocationWebSearchLink() {
  const input = getLocationSearchInput();
  const query = [input.hint, input.postText, input.commentsText]
    .filter(Boolean)
    .join(" ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  document.getElementById("location-web-search-link").href = `https://www.google.com/search?q=${encodeURIComponent(query || "印西市 災害 場所")}`;
}

async function runFreeLocationSearch() {
  const button = document.getElementById("free-location-search-button");
  const status = document.getElementById("location-search-status");
  const input = getLocationSearchInput();
  if (![input.postText, input.commentsText, input.hint].some(Boolean)) {
    status.textContent = "投稿本文、コメント、場所の手掛かりのいずれかを入力してください。";
    return;
  }
  button.disabled = true;
  status.textContent = "地名・施設名・道路名を抽出して、公開地名検索に照会しています...";
  try {
    const candidates = await findFreeLocationCandidates(input);
    locationSearchContext.candidates = candidates;
    renderLocationCandidates();
    status.textContent = candidates.length
      ? `${candidates.length}件の候補が見つかりました。市外候補も含め、根拠と地図を確認してください。`
      : "候補を特定できませんでした。コメントで町名・目印を確認するか、AI補完・Web検索を利用してください。";
  } catch (error) {
    status.textContent = `候補検索に失敗しました（${error?.message || "接続エラー"}）。`;
  } finally {
    button.disabled = false;
  }
}

async function findFreeLocationCandidates(input) {
  const queryItems = buildLocationQueries(input);
  const candidates = [];
  for (const item of queryItems.slice(0, 6)) {
    try {
      const response = await fetch(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(item.query)}`);
      if (!response.ok) continue;
      const results = await response.json();
      if (!Array.isArray(results)) continue;
      results.slice(0, item.alias ? 1 : 3).forEach(result => {
        const coordinates = result?.geometry?.coordinates;
        if (!Array.isArray(coordinates) || coordinates.length < 2) return;
        const lng = Number(coordinates[0]);
        const lat = Number(coordinates[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const address = String(result.properties?.title || item.query);
        const tooBroad = /(?:都|道|府|県|市|区|町|村)$/.test(address) && item.query.length > address.length + 3 && !item.alias;
        if (tooBroad) return;
        candidates.push({
          title: item.alias?.title || address,
          address,
          lat,
          lng,
          query: item.query,
          source: item.alias ? "local-alias-gsi" : "gsi",
          confidence: Math.max(0.35, Math.min(1, item.confidence - (tooBroad ? 0.25 : 0))),
          reason: item.alias?.reason || item.reason,
          sourceUrl: item.alias?.sourceUrl || "https://maps.gsi.go.jp/",
          outsideInzai: !INZAI_BOUNDS.contains([lat, lng]),
          autoPin: false
        });
      });
    } catch {}
  }
  return dedupeLocationCandidates(candidates).sort((left, right) => {
    if (left.outsideInzai !== right.outsideInzai) return left.outsideInzai ? 1 : -1;
    return right.confidence - left.confidence;
  }).slice(0, 8);
}

function buildLocationQueries(input) {
  const source = [input.hint, input.postText, input.commentsText].filter(Boolean).join("\n").normalize("NFKC");
  const items = [];
  locationAliases.forEach(alias => {
    if (alias.patterns.some(pattern => source.includes(pattern))) {
      items.push({ query: alias.query, confidence: alias.confidence, reason: alias.reason, alias });
    }
  });

  const addressPattern = /(?:(?:北海道|東京都|(?:京都|大阪)府|.{2,3}県))?(?:[一-龯々ヶケ]{1,12}(?:市|区|町|村))[一-龯々ヶケぁ-んァ-ヶー0-9\-丁目番地号]{2,36}/g;
  (source.match(addressPattern) || []).slice(0, 3).forEach(value => {
    items.push({ query: value, confidence: /\d/.test(value) ? 0.92 : 0.76, reason: "本文またはコメントに住所・自治体名を含む記述があります" });
  });

  const knownPlaces = [
    "千葉ニュータウン中央駅", "印西牧の原駅", "印旛日本医大駅", "木下駅", "小林駅",
    "六軒", "大森", "草深", "船尾", "師戸", "岩戸", "瀬戸", "平賀"
  ];
  knownPlaces.filter(place => source.includes(place)).slice(0, 3).forEach(place => {
    items.push({ query: `千葉県印西市${place}`, confidence: 0.84, reason: "印西市内の既知の地名を検出しました" });
  });

  const municipality = (source.match(/[一-龯々ヶケ]{1,12}(?:市|区|町|村)/) || [])[0] || "印西市";
  const placeTerms = source.match(/[一-龯々ヶケぁ-んァ-ヶーA-Za-z0-9]{2,28}(?:駅|通り|街道|道路|橋|交差点|公園|学校|病院|センター|パレット|ガード|店)/g) || [];
  placeTerms.slice(0, 4).forEach(term => {
    items.push({ query: `千葉県${municipality}${term}`, confidence: 0.66, reason: "施設名・道路名・目印らしい語を検出しました" });
  });

  const hint = String(input.hint || "").replace(/\s+/g, " ").trim();
  if (hint && !items.some(item => item.query.includes(hint))) {
    const prefix = /(?:都|道|府|県|市|区|町|村)/.test(hint) ? "" : `千葉県${municipality}`;
    items.push({ query: `${prefix}${hint}`, confidence: 0.62, reason: "入力された場所の手掛かりを検索しました" });
  }

  const seen = new Set();
  return items.filter(item => {
    const key = item.query.replace(/\s+/g, "");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeLocationCandidates(candidates) {
  const result = [];
  candidates.forEach(candidate => {
    const duplicate = result.find(item => distanceMeters(item.lat, item.lng, candidate.lat, candidate.lng) < 80);
    if (!duplicate) result.push(candidate);
    else if (candidate.confidence > duplicate.confidence) Object.assign(duplicate, candidate);
  });
  return result;
}

async function runAiLocationSearch() {
  const endpoint = String(APP_CONFIG.locationAiEndpoint || "").trim();
  const status = document.getElementById("location-search-status");
  if (!endpoint) {
    status.textContent = "AI連携先は未設定です。無料候補検索またはWeb検索を利用してください。";
    return;
  }
  const button = document.getElementById("ai-location-search-button");
  const input = getLocationSearchInput();
  button.disabled = true;
  status.textContent = "個人情報をマスクし、CBI側のAI連携先で候補を補完しています...";
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        version: "1",
        targetArea: { name: "千葉県印西市", bounds: [[35.735, 140.055], [35.875, 140.245]] },
        postText: redactSensitiveText(input.postText),
        commentsText: redactSensitiveText(input.commentsText),
        locationHint: redactSensitiveText(input.hint),
        existingCandidates: locationSearchContext.candidates.map(candidate => withoutCandidatePrivateFields(candidate))
      })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const aiCandidates = normalizeAiLocationCandidates(payload.candidates || payload.data || []);
    locationSearchContext.candidates = dedupeLocationCandidates([...locationSearchContext.candidates, ...aiCandidates]);
    renderLocationCandidates();
    status.textContent = aiCandidates.length
      ? `AI補完で${aiCandidates.length}件を追加しました。候補の根拠を確認して採用してください。`
      : "AI補完でも新しい候補を特定できませんでした。投稿者への確認を続けてください。";
  } catch (error) {
    status.textContent = `AI補完に失敗しました（${error?.message || "接続エラー"}）。無料候補はそのまま利用できます。`;
    appendSystemWorkLog("AI場所候補検索", "blocked", status.textContent, "CBI側AIエンドポイントと利用者認証を確認する");
  } finally {
    button.disabled = false;
  }
}

function redactSensitiveText(value) {
  return String(value || "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[メール非送信]")
    .replace(/(?:\+?81[- ]?)?0\d{1,4}[- ]?\d{1,4}[- ]?\d{3,4}/g, "[電話番号非送信]")
    .replace(/@[A-Za-z0-9_.]{2,30}/g, "@[アカウント非送信]")
    .slice(0, 4000);
}

function withoutCandidatePrivateFields(candidate) {
  return {
    title: candidate.title,
    address: candidate.address,
    lat: candidate.lat,
    lng: candidate.lng,
    confidence: candidate.confidence,
    source: candidate.source
  };
}

function normalizeAiLocationCandidates(items) {
  if (!Array.isArray(items)) return [];
  return items.map(item => {
    const lat = Number(item.lat ?? item.latitude);
    const lng = Number(item.lng ?? item.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      title: String(item.title || item.name || item.address || "AI場所候補"),
      address: String(item.address || item.title || ""),
      lat,
      lng,
      confidence: Math.max(0, Math.min(1, Number(item.confidence) || 0.5)),
      reason: String(item.reason || "投稿本文とコメントからAIが推定"),
      query: String(item.query || "AI補完"),
      source: "ai",
      sourceUrl: isHttpUrl(item.sourceUrl) ? item.sourceUrl : "",
      outsideInzai: !INZAI_BOUNDS.contains([lat, lng]),
      autoPin: false
    };
  }).filter(Boolean);
}

function renderLocationCandidates() {
  const node = document.getElementById("location-candidate-results");
  const candidates = locationSearchContext.candidates || [];
  if (!candidates.length) {
    node.innerHTML = '<div class="detail-empty">場所候補はまだありません。</div>';
    return;
  }
  node.innerHTML = candidates.map((candidate, index) => `
    <article class="location-candidate-card ${candidate.outsideInzai ? "is-outside" : ""}">
      <div>
        <strong>${escapeHtml(candidate.title)}</strong>
        <p>${escapeHtml(candidate.address || candidate.reason || "候補住所なし")}</p>
        <div class="location-candidate-meta">
          <span class="badge ${candidate.outsideInzai ? "orange" : "green"}">${candidate.outsideInzai ? "印西市外" : "印西市内"}</span>
          <span class="badge blue">確度 ${Math.round(candidate.confidence * 100)}%</span>
          <span class="badge yellow">${escapeHtml(locationCandidateSourceLabel(candidate.source))}</span>
        </div>
        <p>${escapeHtml(candidate.reason || "候補の根拠は未記載です")}</p>
      </div>
      <button class="tool-button primary" type="button" data-location-candidate-index="${index}">この候補を使う</button>
    </article>
  `).join("");
}

function locationCandidateSourceLabel(source) {
  if (source === "image-exif") return "元画像GPS";
  if (source === "ai") return "AI補完";
  if (source === "local-alias-gsi" || source === "public-source-gsi") return "公開資料+地理院";
  return "国土地理院検索";
}

function publicationStatusLabel(value) {
  return ({ internal: "内部確認中", review: "公開承認待ち", published: "公開承認済み" })[value] || "内部確認中";
}

function publicLocationPrecisionLabel(value) {
  return ({ hidden: "位置非公開", approximate: "概略位置", exact: "正確な位置" })[value] || "位置非公開";
}

function handleLocationCandidateAction(event) {
  const button = event.target.closest("[data-location-candidate-index]");
  if (!button) return;
  const candidate = locationSearchContext.candidates[Number(button.dataset.locationCandidateIndex)];
  if (!candidate) return;
  applyLocationCandidate(candidate);
}

function applyLocationCandidate(candidate) {
  const checkedAt = nowLocalInput();
  if (locationSearchContext.source === "collector") {
    collectorLocationCandidate = candidate;
    setFormValue("collector-location-note", candidate.title);
    document.getElementById("collector-location-candidate-status").textContent = `${candidate.title} / ${candidate.outsideInzai ? "印西市外" : "印西市内"} / 確度${Math.round(candidate.confidence * 100)}%`;
  } else if (locationSearchContext.source === "record-form") {
    recordFormLocationCandidate = candidate;
    setFormValue("record-location", candidate.title);
    setFormValue("record-lat", candidate.lat.toFixed(6));
    setFormValue("record-lng", candidate.lng.toFixed(6));
    setFormValue("record-location-status", "pinned");
    setFormValue("record-source-text", getFormValue("location-search-post-text"));
    setFormValue("record-source-comments", getFormValue("location-search-comments"));
  } else {
    const record = records.find(item => item.id === locationSearchContext.recordId);
    if (!record) return;
    record.locationName = candidate.title;
    record.lat = candidate.lat;
    record.lng = candidate.lng;
    record.locationStatus = "pinned";
    record.sourceComments = getFormValue("location-search-comments");
    Object.assign(record, locationCandidateAuditFields(candidate, checkedAt));
    record.assignedTo = "位置・内容確認待ち";
    persistRecords();
    selectedId = record.id;
    ensureRecordsOverlayOn();   // レイヤーが初期オフのままだと「設定した」のに地図に何も出ない（2026-09-25 事業主指摘）
    map.setView([candidate.lat, candidate.lng], Math.max(map.getZoom(), 15));
    renderAll();
  }
  document.getElementById("location-search-dialog").close();
  const placed = records.find(item => item.id === locationSearchContext.recordId);
  document.getElementById("map-status").textContent = `${candidate.title}の緯度経度でピンを設定しました（地図では${recordMarkerShapeLabel(placed)}）。公開前に位置と根拠を確認してください。`;
}

// 記録が地図でどう見えるか（本文に「通行止め」などがあると赤い×、それ以外は色付きのピン）
function recordMarkerShapeLabel(record) {
  const passability = record ? getPassability(record) : "none";
  return passability === "closed" || passability === "impassable" ? "赤い×印" : "色付きのピン";
}

function locationCandidateAuditFields(candidate, checkedAt = nowLocalInput()) {
  return {
    locationCandidateSource: candidate.source || "",
    locationCandidateConfidence: candidate.confidence ?? null,
    locationCandidateQuery: candidate.query || "",
    locationCandidateReason: candidate.reason || "",
    locationCandidateOutsideArea: Boolean(candidate.outsideInzai),
    locationSearchCheckedAt: checkedAt
  };
}

function logSearch(entry) {
  searchLog = [{
    id: `search-${Date.now()}`,
    platform: entry.platform || "web",
    query: entry.query || "",
    operator: entry.operator || "",
    checkedAt: entry.checkedAt || nowLocalInput(),
    method: entry.method || "manual-search",
    resultCount: entry.resultCount ?? "-"
  }, ...searchLog].slice(0, 50);
  try {
    localStorage.setItem(SEARCH_LOG_KEY, JSON.stringify(searchLog));
  } catch {}
  renderSearchLog();
}

function loadSearchLog() {
  try {
    const raw = localStorage.getItem(SEARCH_LOG_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function renderSearchLog() {
  const node = document.getElementById("search-log");
  if (!node) return;
  if (!searchLog.length) {
    node.innerHTML = '<div class="detail-empty">検索履歴はまだありません。</div>';
    return;
  }
  node.innerHTML = searchLog.slice(0, 8).map(item => `
    <div class="search-log-item">
      <strong>${escapeHtml(platformLabels[item.platform] || item.platform)} / ${escapeHtml(item.query || "検索語なし")}</strong>
      <span>${escapeHtml(formatDateTime(item.checkedAt))} ・ ${escapeHtml(item.operator || "確認者未設定")} ・ ${escapeHtml(searchMethodLabels[item.method] || item.method)}</span>
    </div>
  `).join("");
}

function clearSearchLog() {
  searchLog = [];
  try {
    localStorage.removeItem(SEARCH_LOG_KEY);
  } catch {}
  renderSearchLog();
}

function loadOperator() {
  try {
    return localStorage.getItem(OPERATOR_KEY) || "";
  } catch {
    return "";
  }
}

function saveOperator(operator) {
  if (!operator) return;
  try {
    localStorage.setItem(OPERATOR_KEY, operator);
  } catch {}
}

let bunkazaiLoaded = false;
async function ensureBunkazaiLayer() {
  if (bunkazaiLoaded) return;
  bunkazaiLoaded = true;
  try {
    const res = await fetch("../metaverse/bunkazai.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`bunkazai.json HTTP ${res.status}`);
    const data = await res.json();
    const colors = { "国指定": "#e74c3c", "国登録": "#e67e22", "県指定": "#9b59b6", "市指定": "#3498db" };
    (data.spots || []).forEach(b => {
      if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return;
      const marker = L.circleMarker([b.lat, b.lon], {
        radius: 7, color: "#ffffff", weight: 1.5,
        fillColor: colors[b.designation] || "#3498db", fillOpacity: 0.9
      });
      marker.bindPopup(
        `<strong>🏛 ${escapeHtml(b.name)}</strong><br>` +
        `［${escapeHtml(b.designation)}・${escapeHtml(b.type)}${b.era ? "・" + escapeHtml(b.era) : ""}］ 印西市${escapeHtml(b.address)}<br>` +
        (b.description ? `<span style="font-size:11px;">${escapeHtml(b.description.slice(0, 80))}…</span><br>` : "") +
        (b.detailUrl ? `<a href="${b.detailUrl}" target="_blank" rel="noreferrer">市公式ページ（出典）</a> ・ ` : "") +
        `<a href="../metaverse/" target="_blank" rel="noreferrer">3Dで見る</a>`
      );
      marker.addTo(bunkazaiLayer);
    });
  } catch (error) {
    bunkazaiLoaded = false;
    console.error("文化財データの読み込みに失敗:", error);
  }
}

let kominkanLoaded = false;
async function ensureKominkanLayer() {
  if (kominkanLoaded) return;
  kominkanLoaded = true;
  try {
    const res = await fetch("../metaverse/kominkan.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`kominkan.json HTTP ${res.status}`);
    const data = await res.json();
    (data.facilities || []).forEach(k => {
      const marker = L.circleMarker([k.lat, k.lon], {
        radius: 7, color: "#ffffff", weight: 1.5, fillColor: "#00bcd4", fillOpacity: 0.9
      });
      marker.bindPopup(
        `<strong>🏢 ${escapeHtml(k.name)}</strong><br>` +
        `${escapeHtml(k.address)}<br>` +
        `<a href="${k.url}" target="_blank" rel="noreferrer">市公式ページ（出典）</a>`
      );
      marker.addTo(kominkanLayer);
    });
  } catch (error) {
    kominkanLoaded = false;
    console.error("公民館データの読み込みに失敗:", error);
  }
}

let pastFloodLoaded = false;
let pastFloodPoints = [];           // past-flood-points.json の全地点（日付フィルタ用に保持）
let pastFloodSelectedDates = null;  // null=全日付、Set=選択中の日付
async function ensurePastFloodLayer() {
  if (pastFloodLoaded) return;
  pastFloodLoaded = true;
  try {
    const res = await fetch("past-flood-points.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`past-flood-points.json HTTP ${res.status}`);
    const data = await res.json();
    pastFloodPoints = (data.points || []).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon));
    renderPastFloodDateFilter();
    renderPastFloodMarkers();
  } catch (error) {
    pastFloodLoaded = false;
    console.error("過去冠水実績データの読み込みに失敗:", error);
  }
}

// 記録にある日付を列挙し、複数選択で振り返りできるようにする（既定は全日付ON）
function renderPastFloodDateFilter() {
  const box = document.getElementById("past-flood-dates");
  if (!box) return;
  const dates = [...new Set(pastFloodPoints.flatMap(p => p.dates || []))].sort().reverse();
  if (!dates.length) { box.innerHTML = '<span class="past-flood-empty">記録なし</span>'; return; }
  box.innerHTML = dates.map(d => {
    const count = pastFloodPoints.filter(p => (p.dates || []).includes(d)).length;
    const checked = !pastFloodSelectedDates || pastFloodSelectedDates.has(d);
    return `<label class="past-flood-date"><input type="checkbox" data-past-flood-date="${escapeAttribute(d)}" ${checked ? "checked" : ""}> ${escapeHtml(d)}<span class="past-flood-count">${count}</span></label>`;
  }).join("") + '<button type="button" class="past-flood-all" data-past-flood-all>全日付</button>';
}

function handlePastFloodDateChange(event) {
  const box = document.getElementById("past-flood-dates");
  if (!box) return;
  if (event.target.closest("[data-past-flood-all]")) {
    pastFloodSelectedDates = null;
    box.querySelectorAll("[data-past-flood-date]").forEach(input => { input.checked = true; });
  } else if (event.target.matches("[data-past-flood-date]")) {
    pastFloodSelectedDates = new Set([...box.querySelectorAll("[data-past-flood-date]:checked")].map(i => i.dataset.pastFloodDate));
  } else {
    return;
  }
  renderPastFloodMarkers();
}

function renderPastFloodMarkers() {
  pastFloodLayer.clearLayers();
  pastFloodPoints.forEach(p => {
    const dates = p.dates || [];
    if (pastFloodSelectedDates && !dates.some(d => pastFloodSelectedDates.has(d))) return;
    const marker = L.circleMarker([p.lat, p.lon], {
      radius: 8, color: "#ffffff", weight: 1.5, fillColor: "#0d47a1", fillOpacity: 0.85
    });
    marker.bindPopup(
      `<strong>🌊 ${escapeHtml(p.name || "冠水ポイント")}</strong><br>` +
      `冠水確認日: ${escapeHtml(dates.join("、") || "不明")}<br>` +
      (p.note ? `${escapeHtml(p.note)}<br>` : "") +
      `出典: ${p.sourceUrl ? `<a href="${escapeAttribute(p.sourceUrl)}" target="_blank" rel="noreferrer">${escapeHtml(p.source || "記録")}</a>` : escapeHtml(p.source || "運用者記録")}` +
      (p.verifiedBy ? `（確認: ${escapeHtml(p.verifiedBy)}）` : "") +
      `<br><span style="font-size:11px;">過去に冠水が確認された地点の実績です。ハザード想定や現在の冠水状況ではありません。</span>`
    );
    marker.addTo(pastFloodLayer);
  });
}

// 💥 堤防の決壊地点と浸水範囲（公式の推定）（2026-09-23追加）
// 県・水資源機構が公表した浸水状況図（PDF）の線と×印を、運営が緯度経度へ読み取ったもの（levee-breaches.json）。
// CBI の試算は載せない（公式の推定だけを出す＝2026-09-23 事業主決定A）。対象日フィルタは掛けない。
const leveeBreachLayer = L.layerGroup();
const leveeBreachRenderer = L.svg({ pane: "leveeBreachPane" });
let leveeBreachLoaded = false;
async function ensureLeveeBreachLayer() {
  if (leveeBreachLoaded) return;
  leveeBreachLoaded = true;
  try {
    const res = await fetch("levee-breaches.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`levee-breaches.json HTTP ${res.status}`);
    renderLeveeBreaches(await res.json());
  } catch (error) {
    leveeBreachLoaded = false;
    console.error("決壊・浸水範囲データの読み込みに失敗:", error);
  }
}

function renderLeveeBreaches(data) {
  leveeBreachLayer.clearLayers();
  (data.events || []).forEach(ev => {
    const asOf = roadClosureTime(ev.asOf, true);
    const sourceHtml =
      (ev.source?.url ? `出典: <a href="${escapeAttribute(ev.source.url)}" target="_blank" rel="noreferrer">${escapeHtml(ev.source.name)}</a><br>` : "") +
      (ev.mapSource?.url ? `図: <a href="${escapeAttribute(ev.mapSource.url)}" target="_blank" rel="noreferrer">${escapeHtml(ev.mapSource.name)}</a><br>` : "");
    const note = `<span style="font-size:11px;">公表された図の線を運営が地図に写したもので、数十mずれることがあります。最新の状況は出典で確認してください。</span>`;
    // 復旧の状況（過去の記録として、その後どうなったかを添える。2026-10-09）
    const rec = ev.recovery;
    const recDay = rec ? roadClosureTime(`${rec.asOf}T12:00:00+09:00`) : "";
    const recHtml = rec
      ? `<div style="margin:6px 0;padding:6px 8px;border-left:3px solid #2e7d32;background:#f1f8f1;font-size:12px;">` +
        `<strong>その後（${escapeHtml(recDay || rec.asOf)}時点）</strong>：${escapeHtml(rec.summary || "")}` +
        (rec.note ? `<br>${escapeHtml(rec.note)}` : "") +
        (rec.sources || []).map(s => `<br><a href="${escapeAttribute(s.url)}" target="_blank" rel="noreferrer">${escapeHtml(s.name)}</a>`).join("") +
        `</div>`
      : "";
    (ev.floodAreas || []).forEach(area => {
      if (!Array.isArray(area.path) || area.path.length < 3) return;
      L.polygon(area.path, {
        pane: "leveeBreachPane",
        renderer: leveeBreachRenderer,
        color: "#1f3346",
        weight: 2,
        fillColor: "#7fa3c4",
        fillOpacity: 0.35
      }).bindPopup(
        `<strong>🌊 ${escapeHtml(area.name || "浸水範囲（推定）")}</strong><br>` +
        `${escapeHtml(ev.title || "")}${asOf ? `（${escapeHtml(asOf)} 時点）` : ""}<br>` +
        (ev.mapSource?.estimatedBy ? `${escapeHtml(ev.mapSource.estimatedBy)}<br>` : "") +
        recHtml + sourceHtml + note
      ).addTo(leveeBreachLayer);
    });
    (ev.breaches || []).forEach(b => {
      if (!Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return;
      L.marker([b.lat, b.lon], {
        pane: "leveeBreachMarkPane",
        icon: L.divIcon({ className: "levee-breach-mark", html: "✕", iconSize: [28, 28], iconAnchor: [14, 14] }),
        title: `決壊地点：${b.name || ""}`
      }).bindPopup(
        `<strong>💥 決壊地点：${escapeHtml(b.name || "")}</strong><br>` +
        (b.detail ? `${escapeHtml(b.detail)}<br>` : "") +
        `${escapeHtml(ev.title || "")}<br>` +
        recHtml + sourceHtml + note
      ).addTo(leveeBreachLayer);
    });
  });
}

// 🧪 決壊地点からの浸水の試算（CBI・公式ではない）（2026-09-23追加・事業主決定＝一般公開・既定OFF）
// levee-sim.json は 5m標高で「決壊地点につながる、この高さ以下の陸地」を塗ったもの（scripts/levee-breach/）。
// 水位はボタンで切り替える。公式の推定（leveeBreach）の上に、薄い塗り＋太い点線で描く。
const leveeSimLayer = L.layerGroup();
const leveeSimRenderer = L.svg({ pane: "leveeSimPane" });
let leveeSimData = null;
let leveeSimH = null;
async function ensureLeveeSimLayer() {
  if (!leveeSimData) {
    try {
      const res = await fetch("levee-sim.json", { cache: "no-store" });
      if (!res.ok) throw new Error(`levee-sim.json HTTP ${res.status}`);
      leveeSimData = await res.json();
      if (leveeSimH === null) leveeSimH = leveeSimData.defaultH;
    } catch (error) {
      console.error("浸水の試算データの読み込みに失敗:", error);
      return;
    }
  }
  renderLeveeSim();
}

function renderLeveeSim() {
  const box = document.getElementById("levee-sim-levels");
  const levels = leveeSimData?.levels || [];
  if (box) {
    box.innerHTML = levels.map(l =>
      `<button type="button" class="levee-sim-btn${l.h === leveeSimH ? " is-on" : ""}" data-levee-sim-h="${escapeAttribute(String(l.h))}">${escapeHtml(l.h.toFixed(1))}m</button>`
    ).join("") +
      `<p class="levee-sim-note">標高（T.P.）何mまで水が入ったかを選びます。${escapeHtml(leveeSimData?.officialMatch || "")}。` +
      (leveeSimData?.lakeNote ? `<br>${escapeHtml(leveeSimData.lakeNote)}` : "") + `</p>`;
    box.hidden = false;
  }
  leveeSimLayer.clearLayers();
  const level = levels.find(l => l.h === leveeSimH);
  if (!level) return;
  const popup =
    `<strong>🧪 浸水の試算（CBI・公式ではありません）</strong><br>` +
    `標高 T.P.${escapeHtml(level.h.toFixed(1))}m 以下の土地に、決壊地点から水が入った場合：約${escapeHtml(String(level.areaKm2))}km²<br>` +
    `<span style="font-size:11px;">国土地理院の5m標高から計算した目安です。堤防・排水機場・時間の経過・雨は入っていません。川と沼は水が越えないものとして扱っているため、印西市側への広がりは分かりません。実際の浸水範囲は県の発表（💥のレイヤー）で確認してください。</span>`;
  level.polygons.forEach(rings => {
    L.polygon(rings, {
      pane: "leveeSimPane",
      renderer: leveeSimRenderer,
      color: "#ea580c",
      weight: 3,
      dashArray: "6 5",
      fillColor: "#f97316",
      fillOpacity: 0.16
    }).bindPopup(popup).addTo(leveeSimLayer);
  });
}

document.addEventListener("click", event => {
  const btn = event.target.closest?.("[data-levee-sim-h]");
  if (!btn) return;
  leveeSimH = Number(btn.dataset.leveeSimH);
  renderLeveeSim();
});

// 🚇 アンダーパスの位置（国土交通省）（2026-09-23追加・既定OFF）
// 国交省「全国のアンダーパス箇所マップ」の関東分から、印西市とその周りを取り出した underpass-mlit.json。
// 公共データ利用規約1.0。出典は「加工して作成」と書く（国が作ったように見せない）。
const underpassMlitLayer = L.layerGroup();
// 点は冠水の線（450）より上に置き、SVG で描く（canvas だと上の層にクリックを吸われる）
map.createPane("underpassMlitPane");
map.getPane("underpassMlitPane").style.zIndex = 455;
const underpassMlitRenderer = L.svg({ pane: "underpassMlitPane" });
let underpassMlitLoaded = false;
async function ensureUnderpassMlitLayer() {
  if (underpassMlitLoaded) return;
  underpassMlitLoaded = true;
  try {
    const res = await fetch("underpass-mlit.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`underpass-mlit.json HTTP ${res.status}`);
    const data = await res.json();
    const src = data.source || {};
    (data.points || []).forEach(p => {
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return;
      L.circleMarker([p.lat, p.lon], {
        pane: "underpassMlitPane", renderer: underpassMlitRenderer,
        radius: 7, color: "#ffffff", weight: 2, fillColor: "#6d28d9", fillOpacity: 0.9
      }).bindPopup(
        `<strong>🚇 ${escapeHtml(p.name || "アンダーパス")}</strong><br>` +
        (p.road ? `路線: ${escapeHtml(p.road)}<br>` : "") +
        (p.manager ? `管理者: ${escapeHtml(p.manager)}<br>` : "") +
        UNDERPASS_WARNING_HTML +
        `<span class="reference-warning">いま冠水しているかどうかは示していません</span><br>` +
        `<span style="font-size:11px;">${escapeHtml(src.credit || "出典：国土交通省")}（<a href="${escapeAttribute(src.url || "")}" target="_blank" rel="noreferrer">元の地図</a>・${escapeHtml(data.fetchedAt || "")}取得）</span>`
      ).addTo(underpassMlitLayer);
    });
  } catch (error) {
    underpassMlitLoaded = false;
    console.error("アンダーパス（国土交通省）の読み込みに失敗:", error);
  }
}

// 🔥 消防情報（火災・メール配信）（2026-10-11追加）
// 印西地区消防組合の「災害案内メール配信サービス」を CBI 公式メールで受信し、手元の
// scripts/fire_mail_watch.py が本文に「火災」を含むものだけ読み取って fire-incidents.json に書く。
// 鎮火の続報が来れば status=cleared、来なければ受信から一定時間でタイムアウト扱いにする（運用で見直し中）。
// ここでは status="active" のものだけ地図に置く。CBI の受信・判定であり、消防の公式発表そのものではない。
const fireMailLayer = L.layerGroup();
// 🚑 救急支援活動（2026-10-12・救急車の稼働状況を見る用）。火災などとは別のレイヤーで既定OFF
const fireEmsLayer = L.layerGroup();
// 💥 事故（2026-10-21・事業主指示「消防情報でくる事故情報のボタンがない」）。火災ではないので 🔥消防情報 とは別の層にして既定OFF
const fireAccidentLayer = L.layerGroup();
let fireMailData = null;
let fireMailFetching = null;
let fireMailFetchedAt = 0;   // 最後に fire-incidents.json を読みに行った時刻（自動読み直しの間隔に使う）
const FIRE_MAIL_AUTO_REFRESH_MS = 5 * 60 * 1000;   // 開きっぱなしの地図の読み直し間隔（見張りの確認間隔と同じ5分）
const FIRE_DEEP_LINK_RETRY_MS = 20 * 1000;          // 通知リンクの件がまだ公開に無いときの読み直し間隔
const FIRE_DEEP_LINK_MAX_MS = 5 * 60 * 1000;        // 通知リンクの件を待つ上限
const fireMailMarkers = new Map();                  // 記録のid（小文字）→ 地図上のマーク。通知リンクの件へ寄せるため
// 通知リンク（CiDAO のベル・プッシュ：?mode=fire#d=fire-<記録のid>）で開いたか。URL の # は setView が ?mode= を書き換えても残る
const fireDeepLink = (() => {
  const m = String(window.location.hash || "").match(/[#&]d=fire-([0-9a-f]{6,})/i);
  return m ? { id: m[1].toLowerCase(), startedAt: Date.now(), done: false, timer: null, status: "" } : null;
})();

// 🗂 消防の履歴（2026-10-21追加・事業主指示「過去の消防関連調査をまとめてプロットする・どのへんで火災が起きやすいか」→ A案）
// fire-incidents.json に残っている過去の出動を、終わったものも含めて重ねる（既定OFF）。上の「🔥 消防情報」は“いま続いているもの”だけ。
// ・載せるのは 🔥火災・🔍調査活動（火災の疑い）・💥事故。🚑救急支援活動は個人の健康に関わるので載せない（履歴にも出さない）。
// ・個人のお宅・施設が特定されないよう、履歴は粗く出す：位置は約200m四方に丸め、同じ場所・同じ種類は1つの丸にまとめて件数を出し、住所は町丁目までにする。
// ・記録は見張りを始めた 2026-10-11 以降だけ。少ないうちは「起きやすい場所」と言える量ではない。CBIが受信・判定した記録で、消防の公式な統計ではない。
const fireHistoryLayer = L.layerGroup();
const fireHistoryRenderer = L.svg({ pane: "fireHistoryPane" });   // 他の層とクリックを取り合わないよう SVG で描く
const FIRE_HISTORY_KIND = {
  fire: { color: "#dc2626", label: "🔥 火災" },
  investigating: { color: "#ea580c", label: "🔍 調査活動（火災の疑い）" },
  accident: { color: "#2563eb", label: "💥 事故（火災ではない）" }
};
const FIRE_HISTORY_CELL_DEG = 0.002;   // 緯度で約220m・経度で約180m
// 住所から町丁目だけを取り出す（例：「戸神台1丁目1番ローレルスクエアF棟」→「戸神台1丁目」／「滝966番小林牧場入口交差点」→「滝」）。市名（白井市）は残し、無ければ印西市を補う。
function fireHistoryArea(text) {
  const s = String(text || "").trim();
  const m = s.match(/^(白井市)?(\D+?)(?:(\d+)丁目)?(?:\d+番|\d+|$)/);
  const town = m ? m[2].trim() + (m[3] ? `${m[3]}丁目` : "") : s.slice(0, 6);
  return `${/^白井市/.test(s) ? "白井市" : "印西市"}${town}`;
}
function fireHistoryTime(ms) {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}
// 期間・種類の条件に合う履歴の一覧（地図の丸・濃淡と、📊 傾向の集計で同じものを使う）
function fireHistoryFiltered() {
  const panel = document.getElementById("fire-history-panel");
  const days = Number(document.getElementById("fire-history-range")?.value || 0);
  const since = days > 0 ? Date.now() - days * 86400000 : -Infinity;
  const kinds = new Set([...(panel ? panel.querySelectorAll("[data-fh-kind]") : [])].filter(c => c.checked).map(c => c.dataset.fhKind));
  const list = [];
  for (const inc of fireMailData?.incidents || []) {
    if (!FIRE_HISTORY_KIND[inc.kind] || !kinds.has(inc.kind)) continue;   // 救急支援活動（ems）はここで除く
    if (!Number.isFinite(inc.lat) || !Number.isFinite(inc.lon)) continue;
    const at = Date.parse(inc.eventAtIso || inc.receivedAtIso || "");
    if (!(at >= since)) continue;   // 時刻が読めないもの・期間外は除く
    list.push({ kind: inc.kind, lat: inc.lat, lon: inc.lon, at, area: fireHistoryArea(inc.addressText) });
  }
  return { list, days, kinds };
}
// ▦ 濃淡（2026-12-02）：約1km四方の升目ごとの件数を、1色の濃さで塗る（多いほど濃い）。丸より粗いので場所が特定されにくい
const FIRE_GRID_LAT_DEG = 0.009, FIRE_GRID_LON_DEG = 0.011;   // 緯度35.8度で 約1.0km × 約1.0km
const FIRE_GRID_STEPS = [[10, "#7c2d12"], [5, "#c2410c"], [3, "#ef7d33"], [2, "#f9b97a"], [1, "#fde7cf"]];
function fireGridColor(n) { return (FIRE_GRID_STEPS.find(([min]) => n >= min) || FIRE_GRID_STEPS[FIRE_GRID_STEPS.length - 1])[1]; }
function fireHistoryMode() { return document.querySelector('input[name="fire-history-mode"]:checked')?.value || "dots"; }
function renderFireHistory() {
  fireHistoryLayer.clearLayers();
  const panel = document.getElementById("fire-history-panel");
  const summary = document.getElementById("fire-history-summary");
  const status = document.getElementById("fire-history-status");
  if (!panel || !fireMailData) return;
  const { list } = fireHistoryFiltered();
  const mode = fireHistoryMode();
  const gridLegend = document.getElementById("fire-history-grid-legend");
  if (gridLegend) gridLegend.hidden = mode !== "grid";
  const cells = new Map();
  const byKind = {};
  const byArea = new Map();
  for (const inc of list) {
    byKind[inc.kind] = (byKind[inc.kind] || 0) + 1; byArea.set(inc.area, (byArea.get(inc.area) || 0) + 1);
    if (mode === "grid") {
      const gx = Math.floor(inc.lat / FIRE_GRID_LAT_DEG), gy = Math.floor(inc.lon / FIRE_GRID_LON_DEG);
      const key = `${gx}|${gy}`;
      const cell = cells.get(key) || { gx, gy, n: 0, kinds: {}, areas: new Map() };
      cell.n++; cell.kinds[inc.kind] = (cell.kinds[inc.kind] || 0) + 1; cell.areas.set(inc.area, (cell.areas.get(inc.area) || 0) + 1);
      cells.set(key, cell);
      continue;
    }
    const cx = Math.round(inc.lat / FIRE_HISTORY_CELL_DEG), cy = Math.round(inc.lon / FIRE_HISTORY_CELL_DEG);
    const key = `${inc.kind}|${cx}|${cy}`;
    const cell = cells.get(key) || { kind: inc.kind, lat: cx * FIRE_HISTORY_CELL_DEG, lon: cy * FIRE_HISTORY_CELL_DEG, area: inc.area, times: [] };
    cell.times.push(inc.at); cells.set(key, cell);
  }
  const caution = `<span class="reference-warning">CBIが受信・判定した記録で、消防の公式な統計ではありません。</span><br>` +
    `<span style="font-size:11px;">出典：印西地区消防組合 災害案内メール配信サービス（運営が受信した記録）</span>`;
  for (const cell of cells.values()) {
    if (mode === "grid") {
      const lat0 = cell.gx * FIRE_GRID_LAT_DEG, lon0 = cell.gy * FIRE_GRID_LON_DEG;
      const kindText = Object.entries(cell.kinds).map(([k, n]) => `${FIRE_HISTORY_KIND[k].label.split(" ")[0]}${n}`).join("・");
      const areaText = [...cell.areas.entries()].sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n}件`).join("、");
      L.rectangle([[lat0, lon0], [lat0 + FIRE_GRID_LAT_DEG, lon0 + FIRE_GRID_LON_DEG]], {
        pane: "fireHistoryPane", renderer: fireHistoryRenderer,
        color: "#ffffff", weight: 1, fillColor: fireGridColor(cell.n), fillOpacity: 0.62
      }).bindPopup(
        `<strong>約1km四方に ${cell.n}件</strong>（${escapeHtml(kindText)}）<br>${escapeHtml(areaText)}<br>` +
        `<span class="reference-warning">升目は地図上の区切りで、町丁目の境とは一致しません。</span><br>` + caution
      ).addTo(fireHistoryLayer);
      continue;
    }
    const k = FIRE_HISTORY_KIND[cell.kind], n = cell.times.length;
    const times = cell.times.sort((a, b) => a - b).map(fireHistoryTime);
    L.circleMarker([cell.lat, cell.lon], {
      pane: "fireHistoryPane", renderer: fireHistoryRenderer,
      radius: 6 + 3 * Math.min(Math.sqrt(n), 4), color: "#ffffff", weight: 1.5, fillColor: k.color, fillOpacity: 0.6
    }).bindPopup(
      `<strong>${k.label}（${escapeHtml(cell.area)}付近）</strong><br>` +
      `${n}件：${escapeHtml(times.join("、"))}<br>` +
      `<span class="reference-warning">位置は約200m四方に丸めています。</span>` + caution
    ).addTo(fireHistoryLayer);
  }
  const total = list.length;
  const first = (fireMailData.incidents || []).map(i => Date.parse(i.eventAtIso || i.receivedAtIso || "")).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const top = [...byArea.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).slice(0, 3).filter(x => x[1] >= 2);
  if (status) status.textContent = `${total}件`;
  if (summary) {
    const parts = Object.entries(byKind).map(([kind, n]) => `${FIRE_HISTORY_KIND[kind].label.split(" ")[0]}${n}`).join("・");
    summary.innerHTML =
      (total ? `<strong>${total}件</strong>（${escapeHtml(parts)}）／${cells.size}${mode === "grid" ? "升" : "か所"}` : "この条件の記録はありません") +
      (top.length ? `<br>多い町丁目：${escapeHtml(top.map(x => `${x[0]} ${x[1]}件`).join("、"))}` : "") +
      `<br><span class="fire-history-note">記録は${first ? escapeHtml(fireHistoryTime(first)) : "—"}から。数日〜数週間分では傾向とは言えません。救急支援活動は載せていません。</span>`;
  }
  const dialog = document.getElementById("fire-trend-dialog");
  if (dialog?.open) renderFireTrend();   // 開いている傾向の画面も同じ条件で描き直す
}

// 📊 消防の履歴の傾向（2026-12-02・事業主「どの辺で火災が起きやすいかなど、傾向分析できる機能をつけたい」）
// 🗂 履歴の期間・種類の条件のまま、町丁目別・時間帯別・曜日別・週ごとの件数を棒で出す。時刻は発生時刻（本文の「○時○分頃」）。
// 記録の抜け（救急支援も含めた全記録が3日以上途切れた期間）を見つけたら注記する（見張りが止まっていた可能性。10/22〜11/4 に実例）。
const FIRE_TREND_WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const FIRE_TREND_GAP_MS = 3 * 86400000;
function fireTrendJst(ms) { return new Date(ms + 9 * 3600 * 1000); }   // getUTC* で日本時間の値が読める
function fireTrendDate(ms) { const d = fireTrendJst(ms); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; }
// 横棒の一覧（表としても読める）。rows: [{label, n, sub?, attrs?}]
function fireTrendBars(rows, max, opts = {}) {
  const m = Math.max(1, max);
  return `<ol class="fire-trend-bars${opts.ranked ? " is-ranked" : ""}">` + rows.map(r =>
    `<li${r.attrs || ""}><span class="ft-label">${escapeHtml(r.label)}</span>` +
    `<span class="ft-track"><span class="ft-bar${r.n === max && max > 0 ? " is-max" : ""}" style="width:${(r.n / m * 100).toFixed(1)}%"></span></span>` +
    `<span class="ft-n">${r.n}件${r.sub ? `<small>${escapeHtml(r.sub)}</small>` : ""}</span></li>`).join("") + `</ol>`;
}
function renderFireTrend() {
  const body = document.getElementById("fire-trend-body");
  if (!body) return;
  if (!fireMailData) { body.innerHTML = `<p>読み込み中です…</p>`; return; }
  const { list, days, kinds } = fireHistoryFiltered();
  const kindText = Object.keys(FIRE_HISTORY_KIND).filter(k => kinds.has(k)).map(k => FIRE_HISTORY_KIND[k].label.split("（")[0]).join("・") || "（種類が選ばれていません）";
  const cond = `条件：${days > 0 ? `直近${days}日` : "すべての期間"}／${kindText}（地図の「🗂 消防の履歴」の選び方と同じ。変えると描き直します）`;
  if (!list.length) { body.innerHTML = `<p class="fire-trend-cond">${escapeHtml(cond)}</p><p>この条件の記録はありません。</p>`; return; }

  // 記録の期間と、全記録（救急支援を含む）の途切れ
  const allTimes = (fireMailData.incidents || []).map(i => Date.parse(i.eventAtIso || i.receivedAtIso || "")).filter(Number.isFinite).sort((a, b) => a - b);
  const rangeStart = days > 0 ? Math.max(Date.now() - days * 86400000, allTimes[0]) : allTimes[0];
  const spanDays = Math.max(1, (Date.now() - rangeStart) / 86400000);
  const gaps = [];
  for (let i = 1; i < allTimes.length; i++) {
    if (allTimes[i] - allTimes[i - 1] >= FIRE_TREND_GAP_MS && allTimes[i] > rangeStart) gaps.push([allTimes[i - 1], allTimes[i]]);
  }
  const gapDays = gaps.reduce((sum, [a, b]) => sum + (b - Math.max(a, rangeStart)) / 86400000, 0);

  // 種類別
  const byKind = {};
  for (const inc of list) byKind[inc.kind] = (byKind[inc.kind] || 0) + 1;
  const kindParts = Object.keys(FIRE_HISTORY_KIND).filter(k => byKind[k]).map(k => `${FIRE_HISTORY_KIND[k].label.split(" ")[0]}${byKind[k]}`).join("・");

  // 町丁目別（上位10）。押すとその町丁目の記録の真ん中へ寄せる
  const areas = new Map();
  for (const inc of list) {
    const a = areas.get(inc.area) || { n: 0, lat: 0, lon: 0, kinds: {} };
    a.n++; a.lat += inc.lat; a.lon += inc.lon; a.kinds[inc.kind] = (a.kinds[inc.kind] || 0) + 1;
    areas.set(inc.area, a);
  }
  const areaRows = [...areas.entries()].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0], "ja"));
  const areaTop = areaRows.slice(0, 10);
  const areaMax = areaTop[0]?.[1].n || 0;
  const areaHtml = fireTrendBars(areaTop.map(([name, a]) => ({
    label: name, n: a.n,
    sub: Object.keys(FIRE_HISTORY_KIND).filter(k => a.kinds[k]).map(k => `${FIRE_HISTORY_KIND[k].label.split(" ")[0]}${a.kinds[k]}`).join(""),
    attrs: ` role="button" tabindex="0" data-ft-lat="${(Math.round(a.lat / a.n * 500) / 500).toFixed(3)}" data-ft-lon="${(Math.round(a.lon / a.n * 500) / 500).toFixed(3)}" title="地図でこのあたりを見る"`
  })), areaMax, { ranked: true });
  const repeatAreas = areaRows.filter(([, a]) => a.n >= 2).length;

  // 市別
  const cities = { "印西市": 0, "白井市": 0 };
  for (const inc of list) cities[/^白井市/.test(inc.area) ? "白井市" : "印西市"]++;

  // 時間帯別（3時間ごと）・曜日別
  const hours = Array(8).fill(0), weekdays = Array(7).fill(0);
  for (const inc of list) { const d = fireTrendJst(inc.at); hours[Math.floor(d.getUTCHours() / 3)]++; weekdays[d.getUTCDay()]++; }
  const hourHtml = fireTrendBars(hours.map((n, i) => ({ label: `${i * 3}〜${i * 3 + 3}時`, n })), Math.max(...hours));
  const wdOrder = [1, 2, 3, 4, 5, 6, 0];
  const wdHtml = fireTrendBars(wdOrder.map(i => ({ label: `${FIRE_TREND_WEEKDAYS[i]}曜`, n: weekdays[i] })), Math.max(...weekdays));

  // 週ごと（月曜はじまり）。記録の抜けと重なる週は印を付ける
  const weekStart = ms => { const d = fireTrendJst(ms); const dayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 9 * 3600 * 1000; return dayMs - ((d.getUTCDay() + 6) % 7) * 86400000; };
  const weeks = [];
  for (let w = weekStart(rangeStart); w <= Date.now(); w += 7 * 86400000) weeks.push({ start: w, n: 0 });
  for (const inc of list) { const w = weeks.find(x => inc.at >= x.start && inc.at < x.start + 7 * 86400000); if (w) w.n++; }
  const weekMax = Math.max(...weeks.map(w => w.n), 0);
  const weekHtml = fireTrendBars(weeks.map(w => {
    const gap = gaps.some(([a, b]) => a < w.start + 7 * 86400000 && b > w.start);
    return { label: `${fireTrendDate(w.start)}〜${gap ? " ⚠" : ""}`, n: w.n, sub: gap ? "記録の抜けあり" : "" };
  }), weekMax);

  const perMonth = list.length / spanDays * 30;
  const fewNote = list.length < 100 || spanDays < 180
    ? `<p class="fire-trend-warn">⚠ まだ <strong>${list.length}件・約${Math.round(spanDays)}日分</strong> です。1つの町丁目の数件の差や、時間帯・曜日の偏りは偶然でも起こる大きさで、「起きやすい場所・時間」と言える量ではありません。半年〜1年分たまると比べやすくなります。</p>` : "";
  const gapNote = gaps.length
    ? `<p class="fire-trend-warn">⚠ 記録が3日以上まったく無い期間があります（${escapeHtml(gaps.map(([a, b]) => `${fireTrendDate(a)}〜${fireTrendDate(b)}`).join("、"))}・計約${Math.round(gapDays)}日）。救急支援も含めて1件も無いので、見張りが止まっていた可能性があります。その間の件数は少なく出ています。</p>` : "";

  body.innerHTML =
    `<p class="fire-trend-cond">${escapeHtml(cond)}</p>` +
    `<div class="fire-trend-head"><div><strong>${list.length}</strong>件<small>${escapeHtml(kindParts)}</small></div>` +
    `<div><strong>${perMonth.toFixed(1)}</strong>件/30日<small>${escapeHtml(fireTrendDate(rangeStart))}〜きょう（約${Math.round(spanDays)}日）</small></div>` +
    `<div><strong>${areas.size}</strong>町丁目<small>2件以上は${repeatAreas}か所</small></div></div>` +
    fewNote + gapNote +
    `<section><h3>📍 町丁目別（多い順・上位10）</h3><p class="fire-trend-hint">押すと地図でそのあたりを見られます。印西市 ${cities["印西市"]}件・白井市 ${cities["白井市"]}件。</p>${areaHtml}</section>` +
    `<section><h3>🕒 時間帯別（発生時刻・3時間ごと）</h3>${hourHtml}</section>` +
    `<section><h3>📅 曜日別</h3>${wdHtml}</section>` +
    `<section><h3>📈 週ごとの件数（月曜はじまり）</h3>${weekHtml}</section>` +
    `<p class="fire-trend-foot">🚑救急支援活動は含めていません。住所は町丁目まで・地図の位置は丸めて出しています。CBIが受信・判定した記録で、消防の公式な統計ではありません。出典：印西地区消防組合 災害案内メール配信サービス（運営が受信した記録）。</p>`;
}
function openFireTrend() {
  const dialog = document.getElementById("fire-trend-dialog");
  if (!dialog) return;
  renderFireTrend();
  if (!dialog.open) dialog.showModal();
  if (!fireMailData) refreshFireMail().then(renderFireTrend);
}
for (const el of document.querySelectorAll("#fire-history-range, #fire-history-panel [data-fh-kind], input[name=\"fire-history-mode\"]")) el.addEventListener("change", renderFireHistory);
document.getElementById("fire-trend-open")?.addEventListener("click", openFireTrend);
// 「見たいもの」の 📊 傾向（2026-12-02）：🗂 履歴の層が外れていれば足してから、傾向の画面を開く
document.getElementById("fire-trend-quick")?.addEventListener("click", () => {
  const box = document.querySelector('input[data-overlay="fireHistory"]');
  if (box && !box.checked) box.click();
  openFireTrend();
});
// 傾向の画面の「⚙ 期間・種類・地図の表示を変える」：画面を閉じ、左の「🗂 消防の履歴」の操作欄を開いてそこへ寄せる
document.getElementById("fire-trend-settings")?.addEventListener("click", () => {
  document.getElementById("fire-trend-dialog")?.close();
  const panel = document.getElementById("fire-history-panel");
  if (!panel) return;
  panel.closest("details.layer-group")?.setAttribute("open", "");
  expandRightSection(panel);
  setTimeout(() => panel.scrollIntoView({ block: "center" }), 60);
});
// 町丁目の行を押す／Enter で、傾向の画面を閉じて地図をそこへ寄せる（▦ 濃淡でも ● 場所ごとでも、その町丁目の記録が見える縮尺）
function fireTrendFlyFromRow(event) {
  const row = event.target.closest("[data-ft-lat]");
  if (!row || (event.type === "keydown" && event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  document.getElementById("fire-trend-dialog")?.close();
  map.setView([Number(row.dataset.ftLat), Number(row.dataset.ftLon)], 15);
}
document.getElementById("fire-trend-body")?.addEventListener("click", fireTrendFlyFromRow);
document.getElementById("fire-trend-body")?.addEventListener("keydown", fireTrendFlyFromRow);
// 消防の層（🔥消防情報・💥事故・🚑救急支援・🗂履歴）をONにするたびに、公開済みの最新の fire-incidents.json を読み直す
// （2026-10-21・事業主指示「ボタンを押した時に最新の状態となるように」。以前は初回だけ読み、開きっぱなしだと古いままだった）。
// 見張り（PC のタスク）が書き換えた最新の公開版を読むもので、押した瞬間にメールを確認するものではない。
// GitHub Pages の CDN は URL ごとに覚えるので、毎回違う ?_= を付けて古い写しを返させない。同時に何度押しても読み込みは1回にまとめる
function refreshFireMail() {
  if (fireMailFetching) return fireMailFetching;
  // 見張りの最終確認時刻（CiDAO）は並行して取り、届いた時点で左下の札だけ描き直す。JSON の描画はこれを待たない
  // （2026-11-06 改善提案：以前は Promise.all で両方を待っていたため、CiDAO（Vercel）の起動が遅いとマークと通知の案内まで数秒遅れた。
  //  fetchFireWatchCheck は失敗しても投げない。上の抑止の後ろに置き、1回の読み直しにつき1回だけ呼ぶ）
  fetchFireWatchCheck().finally(() => renderFireWatchBadge());
  fireMailFetching = (async () => {
    try {
      const res = await fetch(`fire-incidents.json?_=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`fire-incidents.json HTTP ${res.status}`);
      fireMailData = await res.json();
      renderFireMail(fireMailData);
      renderFireHistory();
    } catch (error) {
      console.error("消防情報（火災）の読み込みに失敗:", error);   // 前に読めた表示（あれば）はそのまま残す
    } finally {
      fireMailFetching = null;
      fireMailFetchedAt = Date.now();   // 失敗しても次の自動読み直しまで待つ（落ちている先を叩き続けない）
      applyFireDeepLink();              // 通知リンクの件が読めたか確かめる（まだなら20秒後にもう一度）
      renderFireWatchBadge();
    }
  })();
  return fireMailFetching;
}

// ── 通知リンクの件へ案内（2026-11-06・事業主決定「A＋5分おき」）──
// 見張り（scripts/fire_mail_watch.py）は「記録 → CiDAO へ通知 → git push」の順で、GitHub Pages の反映は push から約2分かかる。
// そのため通知を押してすぐ開くと、公開の fire-incidents.json にまだその件が無い（2026-11-05 高花の事故で実際に起きた）。
// 読めるまで20秒おきに最大5分読み直し、読めたらその場所へ寄せてポップアップを開く。利用者の操作（再読み込み）は要らない。
function applyFireDeepLink() {
  if (!fireDeepLink || fireDeepLink.done) return;
  clearTimeout(fireDeepLink.timer);
  fireDeepLink.timer = null;
  const inc = (fireMailData?.incidents || []).find(i => String(i.id || "").toLowerCase() === fireDeepLink.id);
  if (inc) {
    fireDeepLink.done = true;
    fireDeepLink.status = "";
    if (Number.isFinite(inc.lat) && Number.isFinite(inc.lon)) {
      // その種類の層が OFF なら ON にする（?mode=fire では火災・調査活動・事故の層は既定 ON。通知は救急支援には出ない）
      const overlay = inc.kind === "ems" ? "fireEms" : inc.kind === "accident" ? "fireAccident" : "fireMail";
      const box = document.querySelector(`input[data-overlay="${overlay}"]`);
      if (box && !box.checked) box.click();
      // setView は 320ms 後に市全域へ合わせ直す（fitToInzai）ので、それより後に寄せる
      const wait = Math.max(0, 600 - (Date.now() - fireDeepLink.startedAt));
      setTimeout(() => {
        userMovedMap = true;   // 以後の自動あわせに動かされない
        inzaiFitDone = true;
        // アニメーションなしで寄せる。flyTo は requestAnimationFrame 頼みで、裏のタブ・隠れた画面では動き切らず moveend が来ないため、
        // 開いた瞬間が裏でも（表に戻ったとき）その場所になっているようにする（2026-11-06 公開版の確認で判明）
        map.setView([inc.lat, inc.lon], Math.max(map.getZoom(), 15), { animate: false });
        const marker = fireMailMarkers.get(fireDeepLink.id);
        if (marker && marker._map) { marker.openPopup(); return; }
        // 記録はあるが地図に無い＝すでに解除（終了）になっている
        const k = FIRE_MAIL_KIND[inc.kind] || FIRE_MAIL_KIND.fire;
        L.popup({ maxWidth: 260 }).setLatLng([inc.lat, inc.lon])
          .setContent(`<strong>${k.emoji} ${escapeHtml(k.label)}（${escapeHtml(inc.addressText || "")}付近）</strong><br><span class="reference-warning">この件はすでに解除（終了）になっています</span>`)
          .openOn(map);
      }, wait);
    }
    renderFireWatchBadge();
    return;
  }
  if (Date.now() - fireDeepLink.startedAt >= FIRE_DEEP_LINK_MAX_MS) {
    fireDeepLink.done = true;
    fireDeepLink.status = "通知の件はまだ地図に出ていません。公開が遅れているか、すでに解除された可能性があります。しばらくして開き直してください";
    renderFireWatchBadge();
    return;
  }
  fireDeepLink.status = "通知の件を地図に反映しています…（公開に1〜2分かかります）";
  renderFireWatchBadge();
  fireDeepLink.timer = setTimeout(() => refreshFireMail(), FIRE_DEEP_LINK_RETRY_MS);
}

// ── 開きっぱなしの地図でも新しい件が出るように（2026-11-06）──
// 消防の層が ON で画面が表に出ているあいだは5分おきに読み直す（見張りの確認間隔と同じ）。
// 裏に回っているタブはブラウザが間隔を伸ばすので、表に戻ったときに5分以上たっていればすぐ読み直す。
function autoRefreshFireMail() {
  if (document.visibilityState !== "visible") return;
  if (![fireMailLayer, fireAccidentLayer, fireEmsLayer, fireHistoryLayer].some(layer => map.hasLayer(layer))) return;
  if (Date.now() - fireMailFetchedAt < FIRE_MAIL_AUTO_REFRESH_MS - 5000) return;
  refreshFireMail();
}
setInterval(autoRefreshFireMail, FIRE_MAIL_AUTO_REFRESH_MS);
document.addEventListener("visibilitychange", autoRefreshFireMail);

// 🔥 消防メールの見張りの最終確認（2026-10-21・事業主指示「『最終確認 ○分前』を表示」）。
// 公開の fire-incidents.json の checkedAt は、変化がない間は約3時間ごとにしか書き換えない（見張りは5分ごとに確認している）ので、
// 実際の確認時刻は見張りが CiDAO に送ったものを読む（/api/disaster/fire-watch・認証なしの GET・確認した時刻だけ返す）。
// 経過は「取得時にサーバーが数えた経過秒＋その後の手元の経過」で数え、手元PCの時計のずれに左右されないようにする。
const FIRE_WATCH_STALE_MIN = 60;   // これ以上確認が届いていなければ「見張りが止まっている可能性」と出す（間隔を空けても誤警告になりにくい値）
let fireWatchCheck;   // undefined=まだ取っていない／null=読めなかった・まだ1回も届いていない／{ at, ageSec, fetchedAt }
let fireWatchBadge = null;
let fireWatchTimer = null;

async function fetchFireWatchCheck() {
  const url = String(APP_CONFIG.fireWatchEndpoint || "").trim();
  if (!url) return;
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const at = Date.parse(body?.checkedAt || "");
    fireWatchCheck = Number.isFinite(at) && Number.isFinite(body.ageSeconds)
      ? { at, ageSec: Math.max(0, body.ageSeconds), fetchedAt: Date.now() }
      : null;
  } catch (error) {
    console.warn("消防の見張りの最終確認を取得できませんでした:", error);
    if (fireWatchCheck === undefined) fireWatchCheck = null;   // 前に取れた値があればそのまま使う
  }
}

function fireWatchAgeText(sec) {
  const m = Math.floor(sec / 60);
  if (m < 1) return "たった今";
  if (m < 60) return `${m}分前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}時間${m % 60 ? `${m % 60}分` : ""}前`;
  return `${Math.floor(h / 24)}日前`;
}

// 消防の層（消防情報・事故・救急支援）のどれかが ON の間だけ、地図の左下に出す。全部 OFF になったら外す。
// 履歴（🗂）は過去の記録なので対象にしない
function renderFireWatchBadge() {
  const on = [fireMailLayer, fireAccidentLayer, fireEmsLayer].some(layer => map.hasLayer(layer));
  if (!on) {
    if (fireWatchBadge?._map) map.removeControl(fireWatchBadge);
    clearInterval(fireWatchTimer);
    fireWatchTimer = null;
    return;
  }
  if (!fireWatchBadge) {
    fireWatchBadge = L.control({ position: "bottomleft" });
    fireWatchBadge.onAdd = () => {
      const el = L.DomUtil.create("div", "fire-watch-badge");
      L.DomEvent.disableClickPropagation(el);
      return el;
    };
  }
  if (!fireWatchBadge._map) fireWatchBadge.addTo(map);
  const el = fireWatchBadge.getContainer();
  if (!el) return;
  let html;
  let stale = false;
  if (fireWatchCheck === undefined) {
    html = `<strong>🔥 消防メール</strong> 最終確認：確認中…`;
  } else if (fireWatchCheck === null) {
    html = `<strong>🔥 消防メール</strong> 最終確認：読めませんでした<br><span>最新は消防本部（0476-45-5119）で確認してください</span>`;
  } else {
    const ageSec = fireWatchCheck.ageSec + (Date.now() - fireWatchCheck.fetchedAt) / 1000;
    stale = ageSec >= FIRE_WATCH_STALE_MIN * 60;
    html = `<strong>${stale ? "⚠ " : "🔥 消防メール "}最終確認 ${escapeHtml(fireWatchAgeText(ageSec))}</strong>（${escapeHtml(fireHistoryTime(fireWatchCheck.at))}）` +
      (stale
        ? `<br><span>確認が届いていません。見張りが止まっている可能性があります。最新は消防本部（0476-45-5119）で確認してください</span>`
        : `<br><span>CBIの見張りがメールを確認した時刻です</span>`);
  }
  if (fireDeepLink?.status) html += `<br><span class="fire-deep-link-status">${escapeHtml(fireDeepLink.status)}</span>`;
  el.classList.toggle("is-stale", stale);
  el.innerHTML = html;
  placeFireWatchBadge();
  // 分の表示を進める（通信はしない）。押し直すと最新を取り直す
  if (!fireWatchTimer) fireWatchTimer = setInterval(renderFireWatchBadge, 30000);
}

// 画面下の記録の帯と重なる分だけ上へ逃がす（県の規制状況図の札 placePrefKiseiBadge と同じ考え方）。
// 左下に札が複数あるときは、いちばん下の札だけが逃がす
function placeFireWatchBadge() {
  const el = fireWatchBadge?._map ? fireWatchBadge.getContainer() : null;
  if (!el) return;
  const bar = document.getElementById("quick-record-bar");
  const mapRect = document.getElementById("map")?.getBoundingClientRect();
  const barRect = bar && !bar.hidden && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect() : null;
  const overlap = mapRect && barRect && barRect.height ? mapRect.bottom - barRect.top : 0;
  const isBottomMost = el.parentElement?.lastElementChild === el;
  el.style.marginBottom = overlap > 0 && isBottomMost ? `${Math.round(overlap + 8)}px` : "";
}
window.addEventListener("resize", () => placeFireWatchBadge());
window.addEventListener("scroll", () => placeFireWatchBadge(), { passive: true });

// kind="fire"＝本文に「火災」の語あり／"investigating"＝「調査活動」の語のみ（火災とは断定できない）／"accident"＝「事故」の語あり（火災ではない）
const FIRE_MAIL_KIND = {
  fire: { emoji: "🔥", cls: "fire-mail-mark", label: "消防情報（火災）",
    warn: "CBIが受信・判定したもので、消防の公式な鎮火発表そのものではありません。鎮火の続報が来るか、受信から一定時間たつと自動的に消します。" },
  investigating: { emoji: "🔍", cls: "fire-mail-mark fire-mail-mark-investigating", label: "消防情報（調査活動・火災の疑い）",
    warn: "本文に「火災」の語は無く「調査活動」とだけ書かれたものです。火災と確定したものではありません。鎮火・続報が来るか、受信から一定時間たつと自動的に消します。" },
  accident: { emoji: "💥", cls: "fire-mail-mark fire-mail-mark-accident", label: "消防情報（事故）",
    warn: "CBIが受信・判定したもので、消防の公式な発表そのものではありません。火災ではありません。続報が来るか、受信から一定時間たつと自動的に消します。" },
  ems: { emoji: "🚑", cls: "fire-mail-mark fire-mail-mark-ems", label: "救急支援活動",
    warn: "消防車が救急支援活動を行っているという速報です。火災ではありません。CBIが受信・判定したもので、消防の公式な発表そのものではありません。終了を知らせるメールは届かないため、受信から1時間で自動的に消します（実際の活動の終了ではありません）。" }
};
// 救急支援活動は終了の知らせが無いので、JSON の更新が遅れても受信から70分を過ぎたら出さない（スクリプトは1時間で終結・巡回は30分間隔）
const FIRE_EMS_MAX_AGE_MS = 70 * 60 * 1000;

function renderFireMail(data) {
  // 読んでいる途中のポップアップが、5分おきの読み直しで閉じないよう、開いていた件を控えて描き直した後に開き直す
  const openId = Array.from(fireMailMarkers).find(([, marker]) => marker.isPopupOpen?.())?.[0] || null;
  fireMailLayer.clearLayers();
  fireEmsLayer.clearLayers();
  fireAccidentLayer.clearLayers();
  fireMailMarkers.clear();
  (data.incidents || []).forEach(inc => {
    if (inc.status !== "active") return;
    if (!Number.isFinite(inc.lat) || !Number.isFinite(inc.lon)) return;
    const isEms = inc.kind === "ems";
    if (isEms) {
      const at = Date.parse(inc.receivedAtIso || "");
      if (!Number.isFinite(at) || Date.now() - at > FIRE_EMS_MAX_AGE_MS) return;
    }
    const k = FIRE_MAIL_KIND[inc.kind] || FIRE_MAIL_KIND.fire;
    const received = roadClosureTime(inc.receivedAtIso, true);
    const marker = L.marker([inc.lat, inc.lon], {
      pane: "fireMailPane",
      icon: L.divIcon({ className: k.cls, html: k.emoji, iconSize: [26, 26], iconAnchor: [13, 13] }),
      title: `${k.label}：${inc.addressText || ""}`
    }).bindPopup(
      `<strong>${k.emoji} ${escapeHtml(k.label)}（${/^白井市/.test(inc.addressText || "") ? "" : "印西市"}${escapeHtml(inc.addressText || "")}付近）</strong><br>` +
      (received ? `受信：${escapeHtml(received)}<br>` : "") +
      `<span class="reference-warning">${escapeHtml(k.warn)}</span><br>` +
      `<span style="font-size:11px;">出典：${escapeHtml(inc.source || "印西地区消防組合 災害案内メール配信サービス")}（テレガイド 0476-45-5119）</span>`
    ).addTo(isEms ? fireEmsLayer : inc.kind === "accident" ? fireAccidentLayer : fireMailLayer);
    if (inc.id) fireMailMarkers.set(String(inc.id).toLowerCase(), marker);   // 通知リンクの件へ寄せるために控える
  });
  if (openId && fireMailMarkers.get(openId)?._map) fireMailMarkers.get(openId).openPopup();
}

// 🚃 鉄道の運休・遅れ区間（2026-09-21追加）
// 市「災害時の公共交通のご案内」は「成田駅～我孫子駅間」のように駅名で来るため、
// 区間の形（rail-segments.json・OpenStreetMap 由来／pipeline/build_rail_segments.py で生成）と
// どこが止まっているか（rail-status.json・市の発表を見て人が書き換える）を分けて持つ。
// 冠水の赤・青と色が混ざるので既定OFF。ONにした人にだけ描く。
const RAIL_STATE_STYLE = {
  suspended: { label: "運休", color: "#b91c1c", weight: 8 },
  disrupted: { label: "遅れ・運休", color: "#dc2626", weight: 8 },
  delayed: { label: "遅れ", color: "#d97706", weight: 7 },
  restored: { label: "運転再開", color: "#2f855a", weight: 6 }
};
// 発表からこれだけ経ったら「古い情報かもしれない」と添える
const RAIL_STALE_HOURS = 6;
const railStatusLayer = L.layerGroup();
// 地図全体は canvas 描画（preferCanvas）だが、この層だけは SVG で描く。
// 区間は多くて23本と少なく、canvas だと他の層とクリックを取り合ってポップアップが開かない。
const railStatusRenderer = L.svg({ pane: "railStatusPane" });
let railStatusLoaded = false;
let railSegmentsData = null;
let railStatusData = null;

// 運休の状態は CiDAO から取る（市が再開を発表するとサーバー側で自動的に解除される）。
// 通信できないときだけ、同じフォルダの静的ファイルを使う（古い情報が残りうるので最後の手段）。
async function fetchRailStatusData() {
  const endpoint = String(APP_CONFIG.railStatusEndpoint || "").trim();
  if (endpoint) {
    try {
      const res = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      payload.fromServer = true;
      return payload;
    } catch (error) {
      console.warn("運行情報APIを取得できないため静的ファイルを使います:", error);
    }
  }
  const res = await fetch("rail-status.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`rail-status.json HTTP ${res.status}`);
  const payload = await res.json();
  payload.fromServer = false;
  return payload;
}

async function ensureRailStatusLayer() {
  if (railStatusLoaded) return;
  railStatusLoaded = true;
  try {
    const [segments, status] = await Promise.all([
      fetch("rail-segments.json", { cache: "no-store" }),
      fetchRailStatusData()
    ]);
    if (!segments.ok) throw new Error(`rail-segments.json HTTP ${segments.status}`);
    railSegmentsData = await segments.json();
    railStatusData = status;
    if (Array.isArray(status.cleared) && status.cleared.length) {
      console.info("運行情報：解除済みのため表示していない項目", status.cleared);
    }
    renderRailStatus();
  } catch (error) {
    railStatusLoaded = false;
    console.error("鉄道の運行情報の読み込みに失敗:", error);
    document.getElementById("map-status").textContent =
      `鉄道の運行情報を取得できませんでした（${error?.message || "接続エラー"}）。`;
  }
}

function railStatusTime(iso) {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function railStatusIsStale(iso) {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return false;
  return Date.now() - time > RAIL_STALE_HOURS * 3600 * 1000;
}

function renderRailStatus() {
  railStatusLayer.clearLayers();
  if (!railSegmentsData || !railStatusData) return;
  const lines = railSegmentsData.lines || [];
  const source = railStatusData.source || {};
  let drawn = 0;

  (railStatusData.railways || []).forEach(entry => {
    const line = lines.find(item => item.id === entry.line);
    if (!line) return;
    const names = (line.stations || []).map(station => station.name);
    const fromIndex = names.indexOf(entry.from);
    const toIndex = names.indexOf(entry.to);
    // 駅名が路線のどこにも無ければ描かない（誤った区間を赤くしないため）
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    const [start, end] = fromIndex < toIndex ? [fromIndex, toIndex] : [toIndex, fromIndex];
    const style = RAIL_STATE_STYLE[entry.state] || RAIL_STATE_STYLE.delayed;
    const announced = railStatusTime(entry.announcedAt || railStatusData.updatedAt);
    const stale = railStatusIsStale(entry.announcedAt || railStatusData.updatedAt);
    // 出典は項目ごと。市の案内に載らない事業者発表を運営が確認して登録した項目（sourceType: operator）は
    // その事業者を出典として出し、線の名前も実際の路線名（例：北総線の線路を走るスカイアクセス線）で見せる
    const operatorSourced = entry.sourceType === "operator";
    const entrySource = entry.sourceUrl ? { url: entry.sourceUrl, label: entry.sourceLabel } : source;
    const infoUrl = operatorSourced ? entry.sourceUrl : line.infoUrl;
    const popup =
      `<strong>🚃 ${escapeHtml(entry.lineLabel || line.name)}</strong><br>` +
      `<span style="color:${style.color};font-weight:700;">${escapeHtml(entry.from)}〜${escapeHtml(entry.to)}：${escapeHtml(style.label)}</span><br>` +
      (entry.detail ? `${escapeHtml(entry.detail)}<br>` : "") +
      (announced ? `発表: ${escapeHtml(announced)} 時点<br>` : "") +
      (entrySource.url
        ? `出典: <a href="${escapeAttribute(entrySource.url)}" target="_blank" rel="noreferrer">${escapeHtml(entrySource.label || "印西市")}</a>${operatorSourced ? "（運営が確認して登録）" : ""}<br>`
        : "") +
      (infoUrl && !operatorSourced
        ? `<a href="${escapeAttribute(infoUrl)}" target="_blank" rel="noreferrer">${escapeHtml(line.operator || "事業者")}の運行情報を見る ↗</a><br>`
        : "") +
      `<span style="font-size:11px;">${stale ? "⚠ 発表から時間が経っています。" : ""}区間は駅と駅のあいだを目安に塗っています（形の出典: OpenStreetMap）。最新は事業者の発表で確認してください。</span>`;

    (line.segments || []).slice(start, end).forEach(segment => {
      L.polyline(segment.path, {
        pane: "railStatusPane",
        renderer: railStatusRenderer,
        color: style.color,
        weight: style.weight,
        opacity: 0.9,
        lineCap: "round"
      }).bindPopup(popup).addTo(railStatusLayer);
      drawn += 1;
    });
  });

  const buses = (railStatusData.buses || []).map(bus =>
    `${String(bus.name || "").replace(/^路線バス\s*/, "")}（${RAIL_STATE_STYLE[bus.state]?.label || "運行情報"}）`
  );
  // 時刻は、出している項目のうちいちばん新しい発表の時刻にする。市の発表（updatedAt）だけを見ると、
  // 運営が今朝登録し直した項目があっても昨日の時刻と⚠が出ていた（2026-09-22 事業主指摘）
  const announcedTimes = [...(railStatusData.railways || []), ...(railStatusData.buses || [])]
    .map(item => item.announcedAt)
    .concat(railStatusData.updatedAt)
    .filter(Boolean)
    .sort((a, b) => Date.parse(b) - Date.parse(a));
  const newest = announcedTimes[0] || railStatusData.updatedAt;
  const updated = railStatusTime(newest);
  // 市が再開を発表した区間はサーバー側で外れる（cleared）。黙って消えると不安なので一言添える
  const cleared = Array.isArray(railStatusData.cleared) ? railStatusData.cleared : [];
  const stale = railStatusIsStale(newest);

  // 地図を覆わないよう、ふだんは1行の要約だけ出し、バス路線名などは「詳しく」で開く（2026-09-21 指摘）
  const summary = [];
  if (drawn) summary.push(`🚃 鉄道 ${drawn}区間`);
  if (buses.length) summary.push(`🚌 バス ${buses.length}路線`);
  const operatorRails = (railStatusData.railways || []).filter(r => r.sourceType === "operator");
  const head = summary.length
    ? `${summary.join("・")}が運休・遅れ${updated ? `（${updated} ${operatorRails.length ? "市・事業者の発表" : "市発表"}）` : ""}`
    : "🚃 登録中の運休・遅れはありません（平常という意味ではありません）";

  const details = [];
  // 市の案内に載らず、運営が事業者の発表を確認して登録した区間（出典を分けて見せる）
  operatorRails.forEach(r => details.push(`<li>${escapeHtml(r.lineLabel || "鉄道")} ${escapeHtml(r.from)}〜${escapeHtml(r.to)}：${escapeHtml(r.sourceLabel || "事業者")}の発表を運営が確認${r.announcedAt ? `（${escapeHtml(railStatusTime(r.announcedAt))} 時点）` : ""}</li>`));
  if (buses.length) details.push(`<li>路線バス：${buses.map(escapeHtml).join(" ／ ")}</li>`);
  if (cleared.length) details.push(`<li>${cleared.length}件は解除済みのため表示していません（${escapeHtml(cleared[0].why || "解除")}）</li>`);
  if (!railStatusData.fromServer) details.push("<li>最新の状態を取得できなかったため、保存済みの内容を表示しています</li>");
  if (stale) details.push("<li>⚠ 発表から時間が経っています。事業者の最新情報を確認してください</li>");

  const status = document.getElementById("map-status");
  // ✕ で文字だけ隠せる（赤い線は残る）。チェックを入れ直すとまた出る（2026-09-21 指摘：地図が見えない）
  const hide = `<button type="button" class="rail-status-hide" data-rail-status-hide aria-label="運休の表示を隠す" title="文字だけ隠す（線は残ります）">隠す</button>`;
  // 「鉄道」レイヤーの灰色の点線（線路の位置）を、色の薄い運休と読み違えないよう見分け方を添える（2026-09-22 事業主指摘）
  const railwayShown = Boolean(document.querySelector('[data-overlay="railway"]')?.checked);
  const legend = drawn
    ? `<div class="rail-status-legend"><span class="rail-legend-item"><span class="rail-legend-red"></span>運休・遅れ</span>${railwayShown ? `<span class="rail-legend-item"><span class="rail-legend-gray"></span>線路の位置（平常も表示）</span>` : ""}</div>`
    : "";
  status.innerHTML = details.length
    ? `<div class="rail-status-box"><div class="rail-status-main"><details class="rail-status-summary"><summary>${escapeHtml(head)}${stale ? " ⚠" : ""}　<span class="rail-status-more">詳しく ▾</span><span class="rail-status-less">閉じる ▴</span></summary><ul>${details.join("")}</ul></details>${legend}${railOperatorLinksHtml()}</div>${hide}</div>`
    : `<div class="rail-status-box"><div class="rail-status-main"><span>${escapeHtml(head)}</span>${legend}${railOperatorLinksHtml()}</div>${hide}</div>`;
  status.querySelector("[data-rail-status-hide]")?.addEventListener("click", clearRailStatusNote);
}

// 事業者の運行情報へのリンク（2026-09-28 事業主決定A）。市の案内より早く出ることがあるので、利用者が自分で最新を確かめられるように。
// 事業者のページは読み取らない（北総鉄道は運行情報の転載・体裁を変えた公開を禁止）。リンクだけ
const RAIL_OPERATOR_LINKS = [
  { label: "JR成田線", url: "https://traininfo.jreast.co.jp/train_info/line.aspx?gid=1&lineid=naritaline" },
  { label: "北総線", url: "https://www.hokuso-railway.co.jp/train_info/" },
  { label: "スカイアクセス線（京成）", url: "https://www.keisei.co.jp/traininfo/index.php" }
];
// 電車がいまどこを走っているか（京成・北総・芝山。JRは入っていない）。これもリンクだけ（2026-12-23 事業主決定A）
const RAIL_POSITION_URL = "https://zaisen.tid-keisei.jp/html/zaisen.html";

function railOperatorLinksHtml() {
  return `<div class="rail-status-links">最新の運行情報：` +
    RAIL_OPERATOR_LINKS.map(link => `<a href="${escapeAttribute(link.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)} ↗</a>`).join("・") +
    `</div>` +
    `<div class="rail-status-links">電車の今の位置：<a href="${escapeAttribute(RAIL_POSITION_URL)}" target="_blank" rel="noopener noreferrer">京成・北総の走行位置 ↗</a>（「路線選択」で「成田スカイアクセス線・北総線」）</div>`;
}

// 表示欄が運休の文だけなら空にする（ほかの層の案内が入っていたら触らない）
function clearRailStatusNote() {
  const status = document.getElementById("map-status");
  if (status?.querySelector(".rail-status-box")) status.innerHTML = "";
}

// ---------------------------------------------------------------------------
// 🚧 県の規制状況図（規制中の区間）
// ---------------------------------------------------------------------------
// 千葉県「県管理道路の通行規制情報」のPDF（国交省の地図画面に赤線を引いた図）の分割図1/3を、
// GitHub Actions が地理院地図と照合して線に直している（pipeline/build_pref_road_kisei.py）。
// 県のページからPDFが消えると published=false になり、線も消える（2026-09-25 事業主指示）。
const prefKiseiLayer = L.layerGroup();
const prefKiseiRenderer = L.svg({ pane: "prefKiseiPane" });
let prefKiseiTimer = null;
let prefKiseiData = null;
// CBI が最後に県のページを確かめた時刻（CiDAO が30分ごとに記録。取れなければ null）
let prefKiseiCheck = null;
let prefKiseiBadge = null;

async function refreshPrefKisei() {
  const statusEl = document.getElementById("pref-kisei-status");
  const checkUrl = String(APP_CONFIG.prefKiseiCheckEndpoint || "").trim();
  const [dataRes, checkRes] = await Promise.allSettled([
    fetch("pref-road-kisei.json", { cache: "no-store" }).then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }),
    checkUrl
      ? fetch(checkUrl, { headers: { Accept: "application/json" }, cache: "no-store" }).then(res => (res.ok ? res.json() : null))
      : Promise.resolve(null)
  ]);
  if (checkRes.status === "fulfilled" && checkRes.value?.lastCheck) prefKiseiCheck = checkRes.value.lastCheck;
  if (dataRes.status === "fulfilled") {
    prefKiseiData = dataRes.value;
    renderPrefKisei(prefKiseiData);
  } else {
    console.error("県の規制状況図の読み込みに失敗:", dataRes.reason);
    if (statusEl) statusEl.textContent = "読み込めませんでした";
  }
}

// 「県の発表：9月25日14時時点／最終確認：9/26 08:42（30分ごと）」
function prefKiseiTimes(data) {
  const asOf = data?.published ? (data.asOf || "時点不明") : "掲載なし";
  const checked = prefKiseiCheck?.checkedAt ? roadClosureTime(prefKiseiCheck.checkedAt, true) : "";
  const failed = prefKiseiCheck && !prefKiseiCheck.ok;
  return {
    asOf,
    checked: checked ? `${checked}${failed ? "（県のページを読めませんでした）" : ""}` : "",
    text: `県の発表：${asOf}${checked ? `／最終確認：${checked}${failed ? "（読めず）" : ""}（30分ごと）` : ""}`
  };
}

// 層を ON にしている間だけ、地図の左下に県の図の時点と最終確認を出す（2026-09-26 事業主指示）
function showPrefKiseiBadge(show) {
  if (!show) {
    if (prefKiseiBadge) map.removeControl(prefKiseiBadge);
    return;
  }
  if (!prefKiseiBadge) {
    prefKiseiBadge = L.control({ position: "bottomleft" });
    prefKiseiBadge.onAdd = () => {
      const el = L.DomUtil.create("div", "pref-kisei-badge");
      L.DomEvent.disableClickPropagation(el);
      return el;
    };
  }
  if (!prefKiseiBadge._map) prefKiseiBadge.addTo(map);
  const el = prefKiseiBadge.getContainer();
  if (!el) return;
  const times = prefKiseiTimes(prefKiseiData);
  el.innerHTML =
    `<strong>🚧 県の規制状況図</strong> ${escapeHtml(times.asOf)}` +
    (times.checked ? `<br><span>最終確認 ${escapeHtml(times.checked)}（30分ごと）</span>` : "");
  placePrefKiseiBadge();
}

// 画面下の記録の帯（#quick-record-bar・スマホでは画面に固定）と重なる分だけ、見出しを上へ逃がす。
// 固定の余白（スマホ 50px）では帯の高さに足りず「通れない道を追加」に重なっていた（2026-09-28 事業主指摘）。
// 帯は画面に固定・地図はページと一緒に動くので、スクロールと画面の大きさが変わるたびに測り直す
function placePrefKiseiBadge() {
  const el = prefKiseiBadge?._map ? prefKiseiBadge.getContainer() : null;
  if (!el) return;
  const bar = document.getElementById("quick-record-bar");
  const mapRect = document.getElementById("map")?.getBoundingClientRect();
  const barRect = bar && !bar.hidden && getComputedStyle(bar).display !== "none" ? bar.getBoundingClientRect() : null;
  const overlap = mapRect && barRect && barRect.height ? mapRect.bottom - barRect.top : 0;
  el.style.marginBottom = overlap > 0 ? `${Math.round(overlap + 8)}px` : "";
}
window.addEventListener("resize", () => placePrefKiseiBadge());
window.addEventListener("scroll", () => placePrefKiseiBadge(), { passive: true });

function renderPrefKisei(data) {
  const statusEl = document.getElementById("pref-kisei-status");
  prefKiseiLayer.clearLayers();
  const lines = data?.published && Array.isArray(data.lines) ? data.lines : [];
  const page = data?.source?.pageUrl || "https://www.pref.chiba.lg.jp/doukan/douroiji/kiseijyouhou.html";
  // 開くたびに組み立てる（最終確認の時刻が線を描いた後に変わるため）
  const popup = (line) => {
    const times = prefKiseiTimes(prefKiseiData);
    const snap = line?.snap || null;
    return `<strong>🚧 規制中（被災）区間</strong><br>` +
      `千葉県の道路規制状況図（県の発表：${escapeHtml(times.asOf)}）<br>` +
      (times.checked ? `最終確認：${escapeHtml(times.checked)}（CBIが30分ごとに確認）<br>` : "") +
      `<span style="font-size:11px;">県の図の赤線をCBIが地図に写したもので、<strong>数十m〜100mほどずれる</strong>ことがあります。区間の端も正確ではありません。主に国道・県道で、市町村道は入っていません。</span><br>` +
      // 近くの国道・県道へ寄せたかどうか（2026-09-28 事業主決定A・pipeline/snap_roads.py）
      (snap?.snapped
        ? `<span style="font-size:11px;">📍 近くの国道・県道（© OpenStreetMap）に寄せて表示しています（平均${escapeHtml(String(snap.meanShiftM))}m動かしました）。</span><br>`
        : snap ? `<span style="font-size:11px;">📍 近くに合う国道・県道が無いため、県の図を写したままです。</span><br>` : "") +
      // 根拠資料（線の元にした県のPDF）を直接開けるようにする（2026-09-28 事業主指示）。
      // 県は同じ名前のPDFを差し替えたり前日分を消したりするので、線より新しい図が開くこと・開けないことがある旨を添える
      (/^https:\/\//.test(String(prefKiseiData?.pdfUrl || ""))
        ? `📄 根拠の図：<a href="${escapeAttribute(prefKiseiData.pdfUrl)}" target="_blank" rel="noreferrer">県の道路規制状況図（PDF・${escapeHtml(times.asOf)}）</a>` +
          `<br><span style="font-size:11px;">県が図を差し替えると、ここより新しい図が開くことがあります。開けないときは下の出典のページから。</span><br>`
        : "") +
      `出典: <a href="${escapeAttribute(page)}" target="_blank" rel="noreferrer">千葉県 県管理道路の通行規制情報</a>`;
  };
  if (map.hasLayer(prefKiseiLayer)) showPrefKiseiBadge(true);
  lines.forEach((line, lineIndex) => {
    if (!Array.isArray(line.path) || line.path.length < 2) return;
    L.polyline(line.path, {
      pane: "prefKiseiPane",
      renderer: prefKiseiRenderer,
      color: "#e0161e",
      weight: 6,
      opacity: 0.85,
      lineCap: "round"
    }).bindPopup(() => popup(line) + relatedHtmlFor(`pref:${lineIndex}`)).addTo(prefKiseiLayer);
  });
  if (!statusEl) return;
  const times = prefKiseiTimes(data);
  const checkedPart = times.checked ? `／最終確認 ${times.checked}` : "";
  if (!data?.published) statusEl.textContent = `いま県の掲載はありません${checkedPart}`;
  else if (data.message) statusEl.textContent = `${data.asOf || ""} ${data.message}${checkedPart}`.trim();
  else statusEl.textContent = `県の発表 ${data.asOf || ""}・線 ${lines.length}本${checkedPart}`;
}

// ---------------------------------------------------------------------------
// 🚧 通行止め（役所の発表）
// ---------------------------------------------------------------------------
// CiDAO の巡回が千葉国道事務所・千葉県・印西市のページを読み（pg_cron 5分・35分。佐倉市・印西市は30分ごと、ほかは minIntervalMinutes 50 で毎時）、解除も自動で外す（src/lib/disaster-road-closures.ts）。
// 役所の発表には座標がないので、線を引くのは運営が位置を確かめた件（path あり）だけ。それ以外は一覧に文字で出す
// （2026-09-22 事業主決定：情報源は役所のみ・まず印西市周辺・線は運営が確かめたものだけ）。
const roadClosuresLayer = L.layerGroup();
// 他の層と同じ理由で SVG（canvas だとクリックを吸われてポップアップが開かない）
const roadClosuresRenderer = L.svg({ pane: "roadClosuresPane" });
const ROAD_CLOSURE_REFRESH_MS = 10 * 60 * 1000;
let roadClosuresData = null;
let roadClosuresTimer = null;

// 通行止めが「いつから続いているか」。役所が発表日時を出していればそれ、無ければ
// CBIの巡回が初めて確認した時刻（firstSeenAt）を起点にする。どちらも継続の長さを見るための
// 目安で、実際に通行止めになった時刻とは限らない（2026-09-23 事業主指示）。
function roadClosureStart(item) {
  return item?.publishedAt || item?.firstSeenAt || "";
}

function roadClosureDuration(fromIso, toIso) {
  const from = Date.parse(fromIso || "");
  const to = toIso ? Date.parse(toIso) : Date.now();
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return "";
  const minutes = Math.floor((to - from) / 60000);
  if (minutes < 60) return `${minutes}分`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return days ? `${days}日${hours}時間` : `${hours}時間`;
}

function roadClosureContinuedText(item) {
  const text = roadClosureDuration(roadClosureStart(item));
  if (!text) return "";
  return item.publishedAt ? `${text} 継続中` : `${text} 継続中（確認できた時刻から）`;
}

function roadClosureTime(iso, withTime = false) {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return "";
  const opts = withTime
    ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { month: "numeric", day: "numeric" };
  return new Date(time).toLocaleString("ja-JP", opts);
}

// 情報源の名前は「通行止め：印西市」なので、出典には「印西市」だけを出す
function roadClosureSourceName(label) {
  return String(label || "役所の発表").replace(/^通行止め[：:]\s*/, "");
}

function roadClosureName(item) {
  // 路線名の無い件（佐倉市のマイマップなど）は場所だけを出す
  if (!item.road) return item.place || "道路";
  const road = item.road;
  return item.place ? `${road}（${item.place}）` : road;
}

async function refreshRoadClosures() {
  const statusEl = document.getElementById("road-closures-status");
  const endpoint = String(APP_CONFIG.roadClosuresEndpoint || "").trim();
  if (!endpoint) return;
  if (statusEl && !roadClosuresData) statusEl.textContent = "読み込み中…";
  try {
    const res = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    roadClosuresData = await res.json();
    renderRoadClosures();
    renderStatusStrip();   // 状況の帯の「通行止め n件」（2026-10-25）
  } catch (error) {
    console.error("通行止め情報の読み込みに失敗:", error);
    // 前回の内容があれば残す（一時的な失敗で一覧を消さない）
    if (statusEl) statusEl.textContent = roadClosuresData
      ? `更新できませんでした（前回の内容を表示中）`
      : `取得できませんでした（${error?.message || "接続エラー"}）`;
  }
}

function renderRoadClosures() {
  const data = roadClosuresData;
  const listEl = document.getElementById("road-closures-list");
  const statusEl = document.getElementById("road-closures-status");
  if (!data || !listEl) return;
  roadClosuresLayer.clearLayers();

  // ⏱ 期間（台風25号・8月豪雨・⏱ 期間）を選んでいるときだけ、役所の発表日時でしぼる（2026-09-23 事業主指示A）。
  // 期間を選んでいないときは、続いている通行止めを「本日」の情報として扱う（今日も通れないため）。
  // 以前は発表日で「過去の実績」側に入り、本日だけにすると続いている46件がすべて隠れていた（2026-09-28 事業主決定）。
  // 分からない件は初めて確認した日時を使う
  const allActive = Array.isArray(data.active) ? data.active : [];
  const periodSelected = recordWhenFilter.from !== null || recordWhenFilter.to !== null;
  const active = periodSelected ? allActive.filter(item => passesWhenFilter(item.publishedAt || item.firstSeenAt))
    : recordWhenFilter.today ? allActive : [];
  const hiddenByWhen = allActive.length - active.length;
  const cleared = Array.isArray(data.recentlyCleared) ? data.recentlyCleared : [];
  const sources = Array.isArray(data.sources) ? data.sources : [];
  let drawn = 0;

  active.forEach(item => {
    if (!Array.isArray(item.path) || item.path.length < 2) return;
    const popup =
      `<strong>🚧 ${escapeHtml(roadClosureName(item))}</strong><br>` +
      `<span style="color:#b8322c;font-weight:700;">通行止め</span>${item.reason ? `（${escapeHtml(item.reason)}）` : ""}<br>` +
      (item.publishedAt ? `発表: ${escapeHtml(roadClosureTime(item.publishedAt))}〜解除の発表まで<br>` : "") +
      (roadClosureContinuedText(item) ? `<span class="closure-continued">⏳ ${escapeHtml(roadClosureContinuedText(item))}</span><br>` : "") +
      (item.url ? `出典: <a href="${escapeAttribute(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(roadClosureSourceName(item.sourceLabel))}</a><br>` : "") +
      `<span style="font-size:11px;">${item.pathSource === "city" ? "線は役所が公開した位置です。" : "線の位置は運営が発表をもとに確かめたものです。"}最新は出典で確認してください。</span>`;
    const bindClosurePopup = layer => layer.bindPopup(() => popup + relatedHtmlFor(`closure:${item.id}`));
    // 破線はすき間を押しても反応しない（約45%が空振り・2026-10-01 事業主指摘）ので、
    // 見えない太い線を下に敷いて当たり判定にする（見た目は変えない）
    bindClosurePopup(L.polyline(item.path, {
      pane: "roadClosuresPane",
      renderer: roadClosuresRenderer,
      color: "#b8322c",
      weight: 20,
      opacity: 0,
      lineCap: "round"
    })).addTo(roadClosuresLayer);
    bindClosurePopup(L.polyline(item.path, {
      pane: "roadClosuresPane",
      renderer: roadClosuresRenderer,
      color: "#b8322c",
      weight: 7,
      opacity: 0.9,
      dashArray: "10 8",
      lineCap: "butt"
    })).addTo(roadClosuresLayer);
    drawn += 1;
  });

  if (statusEl) {
    // 工事の車線規制（千葉国道事務所・severity caution）は通行止めと分けて数える（2026-09-28 平時化・段階2）
    const cautionCount = active.filter(item => item.severity === "caution").length;
    const closureCount = active.length - cautionCount;
    statusEl.textContent = active.length
      ? `通行止め ${closureCount}件${cautionCount ? `・工事の車線規制 ${cautionCount}件` : ""}${drawn ? `（うち地図に線 ${drawn}件）` : "（地図の線なし）"}`
      : hiddenByWhen ? (periodSelected ? `期間の指定で ${hiddenByWhen}件を隠しています` : `「本日」がOFFのため、続いている ${hiddenByWhen}件を隠しています`) : "役所が発表中の通行止めはありません";
  }

  const rowOf = item => {
    // 役所が期間を示している件（印旛土木事務所の工事など）はその終わりまで、無ければ解除の発表まで
    const until = item.periodEnd ? `${roadClosureTime(item.periodEnd)}（予定）` : "解除の発表まで";
    const period = item.publishedAt ? `${roadClosureTime(item.publishedAt)}〜${until}` : `発表日不明〜${until}`;
    // 線は引かない運用（2026-09-22 事業主決定C）。場所は役所の位置図か出典で見てもらう
    const onMapLine = Array.isArray(item.path) && item.path.length >= 2;
    const onMap = onMapLine
      ? (item.pathSource === "city" ? "地図に線あり（役所の位置）" : "地図に線あり（運営が確認）")
      : item.mapUrl ? "場所は位置図で確認" : "場所は出典で確認";
    // 車線規制・片側交互通行は通れる（通行止めではない）。夜間だけの規制は細かい日時を出典で見てもらう
    const caution = item.severity === "caution"
      ? `<span class="road-closure-meta road-closure-caution">⚠ 車線規制（通れるが支障あり）${item.night ? "・夜間に規制" : ""}・日時は出典で確認</span>` : "";
    return `<li><strong>${escapeHtml(roadClosureName(item))}</strong>` + caution +
      `<span class="road-closure-meta">${item.reason ? `${escapeHtml(item.reason)}・` : ""}${escapeHtml(period)}・${onMap}</span>` +
      (roadClosureContinuedText(item) ? `<span class="road-closure-meta closure-continued">⏳ ${escapeHtml(roadClosureContinuedText(item))}</span>` : "") +
      (item.url ? `<a href="${escapeAttribute(item.url)}" target="_blank" rel="noreferrer">出典：${escapeHtml(roadClosureSourceName(item.sourceLabel))} ↗</a>` : "") +
      // 線の無い件は、役所の位置図（区間を赤線で描いた地図）で場所を見てもらう
      (item.mapUrl ? `<br><a href="${escapeAttribute(item.mapUrl)}" target="_blank" rel="noreferrer">📍 位置図（${escapeHtml(roadClosureSourceName(item.sourceLabel))}の${/\.pdf(?:$|[?#])/i.test(item.mapUrl) ? "PDF" : "ページ"}） ↗</a>` : "") +
      // 線の無い件は吹き出しが無いので、名前の一致した市民の記録・SNSをここに添える（段階3）
      (onMapLine ? "" : relatedHtmlFor(`closure:${item.id}`)) +
      `</li>`;
  };
  // 情報源ごとにまとめる。件数の多い情報源（佐倉市のマイマップは50件以上）は畳んで件数だけ見せる
  const groups = new Map();
  active.forEach(item => {
    const name = roadClosureSourceName(item.sourceLabel);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  });
  const rows = [...groups.entries()].map(([name, items]) =>
    `<details class="road-closure-group"${items.length <= 5 ? " open" : ""}><summary>${escapeHtml(name)} ${items.length}件</summary>` +
    `<ul class="road-closure-items">${items.map(rowOf).join("")}</ul></details>`
  );
  const clearedRows = cleared.map(item =>
    `<li>${escapeHtml(roadClosureName(item))}：${escapeHtml(roadClosureTime(item.clearedAt, true))}に${item.clearReason === "announced" ? "解除の発表" : item.clearReason === "operator" ? "運営が解除" : "掲載終了で解除"}` +
    (roadClosureDuration(roadClosureStart(item), item.clearedAt) ? `（${escapeHtml(roadClosureDuration(roadClosureStart(item), item.clearedAt))}で解除）` : "") +
    (item.url ? ` <a href="${escapeAttribute(item.url)}" target="_blank" rel="noreferrer">出典 ↗</a>` : "") + `</li>`
  );
  const failed = sources.filter(s => s.lastStatus === "failed");
  const lastFetched = sources.map(s => s.lastFetchedAt).filter(Boolean).sort().pop();

  listEl.innerHTML =
    (rows.length
      ? rows.join("")
      : `<p class="road-closure-empty">役所の発表で、いま通行止めになっている道はありません。<br>（発表されていない通行止めがあることもあります）</p>`) +
    (clearedRows.length ? `<details class="road-closure-cleared"><summary>24時間以内に解除 ${clearedRows.length}件</summary><ul>${clearedRows.join("")}</ul></details>` : "") +
    (hiddenByWhen && !periodSelected ? `<p class="road-closure-warn">「本日」がOFFのため、いま続いている通行止め ${hiddenByWhen}件を隠しています。凡例の「本日」を押すと出ます。</p>` : "") +
    (hiddenByWhen && periodSelected ? `<p class="road-closure-warn">⏱ 期間の指定で ${hiddenByWhen}件を隠しています（発表が古い通行止めも、解除されるまでは通れません）。凡例の「⏱ 期間」で「すべて」にすると出ます。</p>` : "") +
    (failed.length ? `<p class="road-closure-warn">⚠ 前回 ${failed.map(s => escapeHtml(s.label)).join("・")} を読めませんでした。出典のページで確認してください。</p>` : "") +
    `<p class="road-closure-note">確認先：${sources.map(s => s.url ? `<a href="${escapeAttribute(s.url)}" target="_blank" rel="noreferrer">${escapeHtml(roadClosureSourceName(s.label))}</a>` : escapeHtml(s.label)).join("／") || "―"}` +
    `${lastFetched ? `<br>最終確認：${escapeHtml(roadClosureTime(lastFetched, true))}（佐倉市・印西市・船橋市は30分ごと、ほかは1時間ごと）` : ""}</p>`;
  listEl.hidden = false;
}

function toggleOverlay(name, checked) {
  // 🧊 凍結道路（2026-12-22・名前は事業主「凍結道路で良くないか」）：層は ice-reports.js が持つ。app.js の読み込み中はまだ無いので、あちらが読み込み後に追いつく
  if (name === "iceReports") {
    window.CbiIce?.setLayer(checked);
    return;
  }
  // 県の被災箇所と復旧見込み（2026-10-02）
  if (name === "prefRecovery") {
    setPrefRecoveryLayer(checked);
    return;
  }
  // 地震の震源：波紋と再生の枠も一緒に出す／片付ける（2026-10-02）
  if (name === "quakes") {
    setQuakeLayer(checked);
    return;
  }
  if (name === "teiden") {
    setTeidenLayer(checked);
    return;
  }
  if (name === "prefKisei") {
    clearInterval(prefKiseiTimer);
    prefKiseiTimer = null;
    if (checked) {
      prefKiseiLayer.addTo(map);
      refreshPrefKisei();
      prefKiseiTimer = setInterval(refreshPrefKisei, 10 * 60 * 1000);
    } else {
      map.removeLayer(prefKiseiLayer);
      showPrefKiseiBadge(false);
      const statusEl = document.getElementById("pref-kisei-status");
      if (statusEl) statusEl.textContent = "ONにすると読み込みます";
    }
    return;
  }
  if (name === "roadClosures") {
    const listEl = document.getElementById("road-closures-list");
    if (checked) {
      roadClosuresLayer.addTo(map);
      if (roadClosuresData) renderRoadClosures();
      refreshRoadClosures();
      clearInterval(roadClosuresTimer);
      roadClosuresTimer = cidaoPollInterval(refreshRoadClosures, ROAD_CLOSURE_REFRESH_MS);
    } else {
      map.removeLayer(roadClosuresLayer);
      clearInterval(roadClosuresTimer);
      roadClosuresTimer = null;
      if (listEl) listEl.hidden = true;
      const statusEl = document.getElementById("road-closures-status");
      if (statusEl) statusEl.textContent = "ONにすると読み込みます";
    }
    return;
  }
  if (name === "railStatus") {
    // 読み込み済みなら表示欄の文も出し直す（✕で隠したあと、入れ直せば戻る）
    if (checked) { if (railStatusLoaded && railStatusData) renderRailStatus(); else ensureRailStatusLayer(); railStatusLayer.addTo(map); }
    else { map.removeLayer(railStatusLayer); clearRailStatusNote(); }
    return;
  }
  if (name === "terrainRisk") {
    if (checked) { ensureTerrainRiskLayer(); terrainRiskLayer.addTo(map); }
    else map.removeLayer(terrainRiskLayer);
    return;
  }
  if (name === "roadRisk") {
    if (checked) { ensureRoadRiskLayer(); roadRiskLayer.addTo(map); }
    else map.removeLayer(roadRiskLayer);
    return;
  }
  if (name === "kansui") {
    if (checked) { ensureKansuiLayer(); kansuiLayer.addTo(map); }
    else map.removeLayer(kansuiLayer);
    return;
  }
  if (name === "passedRoads") {
    if (checked) { ensurePassedRoadsLayer(); passedRoadsLayer.addTo(map); }
    else map.removeLayer(passedRoadsLayer);
    return;
  }
  if (name === "snsRoads") {
    if (checked) { ensureSnsRoadsLayer(); snsRoadsLayer.addTo(map); }
    else map.removeLayer(snsRoadsLayer);
    return;
  }
  if (name === "rainForecast") {
    if (checked) { refreshRainForecast(true); rainForecastLayer.addTo(map); }
    else map.removeLayer(rainForecastLayer);
    return;
  }
  if (name === "quakeIntensity") {
    if (checked) { ensureQuakeIntensityLayer(); quakeIntensityLayer.addTo(map); }
    else map.removeLayer(quakeIntensityLayer);
    return;
  }
  if (Object.prototype.hasOwnProperty.call(kikikuruLayers, name)) {
    if (checked) { refreshKikikuru(true); kikikuruLayers[name].addTo(map); }
    else map.removeLayer(kikikuruLayers[name]);
    return;
  }
  if (name === "rainNowcast") {
    if (checked) refreshRainNowcast(true);
    else map.removeLayer(rainNowcastLayer);
    return;
  }
  if (name === "bunkazai") {
    if (checked) { ensureBunkazaiLayer(); bunkazaiLayer.addTo(map); }
    else map.removeLayer(bunkazaiLayer);
    return;
  }
  if (name === "kominkan") {
    if (checked) { ensureKominkanLayer(); kominkanLayer.addTo(map); }
    else map.removeLayer(kominkanLayer);
    return;
  }
  if (name === "underpassMlit") {
    if (checked) { ensureUnderpassMlitLayer(); underpassMlitLayer.addTo(map); }
    else map.removeLayer(underpassMlitLayer);
    return;
  }
  if (name === "leveeSim") {
    const box = document.getElementById("levee-sim-levels");
    if (checked) { ensureLeveeSimLayer(); leveeSimLayer.addTo(map); }
    else { map.removeLayer(leveeSimLayer); if (box) box.hidden = true; }
    return;
  }
  if (name === "leveeBreach") {
    if (checked) { ensureLeveeBreachLayer(); leveeBreachLayer.addTo(map); }
    else map.removeLayer(leveeBreachLayer);
    return;
  }
  if (name === "pastFlood") {
    if (checked) { ensurePastFloodLayer(); pastFloodLayer.addTo(map); }
    else map.removeLayer(pastFloodLayer);
    return;
  }
  if (name === "fireMail") {
    if (checked) { refreshFireMail(); fireMailLayer.addTo(map); }   // ONにするたび最新を読み直す
    else map.removeLayer(fireMailLayer);
    renderFireWatchBadge();   // 左下の「最終確認 ○分前」（消防の層が全部OFFなら外す）
    return;
  }
  if (name === "fireAccident") {
    // 💥 事故：ONにするたび最新を読み直し、読み込み前は前回の表示を出しておく
    if (checked) { refreshFireMail(); fireAccidentLayer.addTo(map); }
    else map.removeLayer(fireAccidentLayer);
    renderFireWatchBadge();
    return;
  }
  if (name === "fireHistory") {
    // 🗂 消防の履歴：読み込み済みならすぐ描き、初回は読み込み後に描く。外すと操作欄も隠す
    const panel = document.getElementById("fire-history-panel");
    if (panel) panel.hidden = !checked;
    if (checked) {
      fireHistoryLayer.addTo(map);
      if (fireMailData) renderFireHistory();   // 前回の分を先に出し、最新が読めたら描き直す
      refreshFireMail();
    } else map.removeLayer(fireHistoryLayer);
    return;
  }
  if (name === "fireEms") {
    // 🚑 救急支援活動：読み込み済みなら先に描き直して70分を過ぎたものを外し、最新が読めたらもう一度描く
    if (checked) {
      fireEmsLayer.addTo(map);
      if (fireMailData) renderFireMail(fireMailData);
      refreshFireMail();
    } else map.removeLayer(fireEmsLayer);
    renderFireWatchBadge();
    return;
  }
  const layerMap = {
    boundary: boundaryLayer,
    relief: hazardLayers.relief,
    floodMax: hazardLayers.floodMax,
    floodPlan: hazardLayers.floodPlan,
    inland: hazardLayers.inland,
    // ⚠ 2026-09-09 修正：landformFc は定義だけあってこの表に無く、チェックしても
    // map.hasLayer() が false のまま＝導入以来ずっと何も表示されていなかった。
    landformFc: hazardLayers.landformFc,
    maskRect: maskRectGroup,
    maskCity: maskCityGroup,
    floodKeizoku: hazardLayers.floodKeizoku,
    kaokuHanran: hazardLayers.kaokuHanran,
    kaokuKagan: hazardLayers.kaokuKagan,
    jshisPshm: jshisLayers.jshisPshm,
    jshisGround: jshisLayers.jshisGround,
    landslide: landslideGroup,
    roadFlood: roadFloodLayer,
    shelters: shelterLayer,
    wells: wellLayer,
    quakes: quakeLayer,
    fire: openDataLayers.fire,
    police: openDataLayers.police,
    cityOffice: openDataLayers.cityOffice,
    emergencyRoute: openDataLayers.emergencyRoute,
    railway: openDataLayers.railway,
    landslideWarning: openDataLayers.landslideWarning,
    landslideSpecial: openDataLayers.landslideSpecial,
    records: recordLayer
  };
  const layer = layerMap[name];
  if (!layer) return;
  if (checked) layer.addTo(map);
  else map.removeLayer(layer);
  // 市オープンデータのレイヤーは、最初にONにされた時だけ取得する
  if (checked && OPEN_DATA_LAYERS[name]) ensureOpenDataLayer(name);
  if (jshisLayers[name]) {
    setJshisLayerStatus(name, checked ? "読込中" : jshisLayerMeta[name].idle);
    updateJshisLegend(name, checked);
  }
}

Object.entries(jshisLayers).forEach(([name, layer]) => {
  layer.on("loading", () => setJshisLayerStatus(name, "読込中"));
  layer.on("load", () => setJshisLayerStatus(name, "表示中"));
  layer.on("tileerror", () => setJshisLayerStatus(name, "取得できません", true));
});

function setJshisLayerStatus(name, text, isError = false) {
  const node = document.getElementById(jshisLayerMeta[name]?.statusId || "");
  if (!node) return;
  node.textContent = text;
  node.classList.toggle("is-error", isError);
}

function updateJshisLegend(name, visible) {
  const legend = document.querySelector(`[data-jshis-legend="${name}"]`);
  if (legend) legend.hidden = !visible;
}

async function refreshRainNowcast(showLayer) {
  const status = document.getElementById("rain-layer-status");
  try {
    const response = await fetch(`https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N1.json?_=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const times = await response.json();
    const latest = Array.isArray(times) ? times.find(item => item?.elements?.includes("hrpns")) : null;
    if (!latest?.basetime || !latest?.validtime) throw new Error("最新時刻がありません");
    const template = `https://www.jma.go.jp/bosai/jmatile/data/nowc/${latest.basetime}/none/${latest.validtime}/surf/hrpns/{z}/{x}/{y}.png`;
    rainNowcastLayer.setUrl(template, false);
    rainNowcastTime = latest.validtime;
    status.textContent = `${formatJmaTime(latest.validtime)}実況・5分更新`;
    status.classList.remove("is-error");
    const enabled = document.querySelector('[data-overlay="rainNowcast"]')?.checked;
    if ((showLayer || enabled) && !map.hasLayer(rainNowcastLayer)) rainNowcastLayer.addTo(map);
  } catch (error) {
    status.textContent = "取得できません";
    status.classList.add("is-error");
    if (showLayer) document.querySelector('[data-overlay="rainNowcast"]').checked = false;
    appendSystemWorkLog("リアルタイム降水レイヤー", "blocked", `気象庁の最新降水データを取得できませんでした: ${error?.message || "不明なエラー"}`, "通信状態と気象庁配信URLを確認する");
  }
}

// ============================================================
// 🎯 震度分布（直近の地震・市町村ごと）
// 気象庁の震源・震度情報の詳細JSONには市町村ごとの震度が入っている。
// 面的な震度分布のタイル配信は公開されていない（2026-09-06調査）ため、
// 市町村の代表点に色分けした丸を置いて「印西とその周りがどれだけ揺れたか」を示す。
// 座標は国土地理院の住所検索で1度だけ引き、端末内に保存して使い回す。
// ============================================================
const quakeIntensityLayer = L.layerGroup();
const QUAKE_CITY_CACHE_KEY = "cbi-disaster-quake-city-points-v1";
const QUAKE_INTENSITY_COLORS = {
  "1": "#b6c7dd", "2": "#79a6d2", "3": "#7fb069", "4": "#ffd166",
  "5-": "#f4a261", "5+": "#e76f51", "6-": "#d1495b", "6+": "#9d0208", "7": "#6a040f"
};
// 関東以外まで丸を置いても印西市の地図では意味がないので、対象を絞る
const QUAKE_TARGET_PREFS = ["千葉県", "茨城県", "埼玉県", "東京都", "神奈川県", "群馬県", "栃木県"];
const QUAKE_CITY_LIMIT = 120;
let quakeIntensityLoaded = false;

function loadQuakeCityCache() {
  try {
    return JSON.parse(localStorage.getItem(QUAKE_CITY_CACHE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function saveQuakeCityCache(cache) {
  try {
    localStorage.setItem(QUAKE_CITY_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // 保存できなくても表示は続ける
  }
}

// 「茨城鹿嶋市」のように県名の一部が頭に付く表記があるため、検索前に落とす
function quakeCityQuery(prefName, cityName) {
  const bare = String(prefName).replace(/[都道府県]$/, "");
  const name = String(cityName).startsWith(bare) ? String(cityName).slice(bare.length) : String(cityName);
  return `${prefName}${name}`;
}

async function geocodeCity(query) {
  const url = `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const rows = await response.json();
  const point = Array.isArray(rows) ? rows[0]?.geometry?.coordinates : null;
  if (!Array.isArray(point) || point.length < 2) return null;
  return { lat: Number(point[1]), lon: Number(point[0]) };
}

async function ensureQuakeIntensityLayer() {
  if (quakeIntensityLoaded) return;
  quakeIntensityLoaded = true;
  const status = document.getElementById("quake-intensity-status");
  const setStatus = (text, isError) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("is-error", Boolean(isError));
  };
  setStatus("直近の地震を確認中");
  try {
    const listUrl = String(APP_CONFIG.earthquakeListEndpoint || "https://www.jma.go.jp/bosai/quake/data/list.json");
    const listResponse = await fetch(`${listUrl}${listUrl.includes("?") ? "&" : "?"}_=${Date.now()}`, { cache: "no-store" });
    if (!listResponse.ok) throw new Error(`HTTP ${listResponse.status}`);
    const list = await listResponse.json();
    const latest = (Array.isArray(list) ? list : []).find(item =>
      String(item.ttl || "").includes("震源・震度") && item.ift !== "取消" && item.json);
    if (!latest) throw new Error("震度情報がありません");

    const detailUrl = `https://www.jma.go.jp/bosai/quake/data/${latest.json}`;
    const detailResponse = await fetch(detailUrl, { cache: "no-store" });
    if (!detailResponse.ok) throw new Error(`詳細 HTTP ${detailResponse.status}`);
    const detail = await detailResponse.json();

    const observation = detail?.Body?.Intensity?.Observation;
    const cities = [];
    (observation?.Pref || []).forEach(pref => {
      if (!QUAKE_TARGET_PREFS.includes(String(pref.Name))) return;
      (pref.Area || []).forEach(area => {
        (area.City || []).forEach(city => {
          if (!city?.Code || !city?.MaxInt) return;
          cities.push({ code: String(city.Code), name: String(city.Name), pref: String(pref.Name), intensity: String(city.MaxInt) });
        });
      });
    });
    if (!cities.length) {
      quakeIntensityLayer.clearLayers();
      setStatus(`${formatDateTime(toDateTimeLocal(latest.at))}の地震：関東で震度の記録はありません`);
      return;
    }

    const cache = loadQuakeCityCache();
    const targets = cities.slice(0, QUAKE_CITY_LIMIT);
    for (const city of targets) {
      if (cache[city.code]) continue;
      try {
        const point = await geocodeCity(quakeCityQuery(city.pref, city.name));
        if (point) cache[city.code] = point;
      } catch {
        // 1件失敗しても他の市町村は描く
      }
    }
    saveQuakeCityCache(cache);

    quakeIntensityLayer.clearLayers();
    let drawn = 0;
    targets.forEach(city => {
      const point = cache[city.code];
      if (!point) return;
      const color = QUAKE_INTENSITY_COLORS[city.intensity] || "#9aa5b1";
      const rank = intensityRank(city.intensity);
      const marker = L.circleMarker([point.lat, point.lon], {
        radius: 8 + Math.min(rank, 7),
        color: "#ffffff",
        weight: 2,
        fillColor: color,
        fillOpacity: 0.9
      });
      marker.bindPopup(
        `<strong>${escapeHtml(city.name)}</strong><br>` +
        `震度 ${escapeHtml(intensityLabel(city.intensity))}<br>` +
        `<span style="font-size:11px;">${escapeHtml(formatDateTime(toDateTimeLocal(latest.at)))} ${escapeHtml(latest.anm || "")}${latest.mag ? ` M${escapeHtml(String(latest.mag))}` : ""}</span><br>` +
        `<span style="font-size:11px;">丸は市町村の代表点です。市内すべてが同じ震度という意味ではありません。</span>`
      );
      marker.addTo(quakeIntensityLayer);
      drawn += 1;
    });
    setStatus(`${formatDateTime(toDateTimeLocal(latest.at))} ${latest.anm || ""}${latest.mag ? ` M${latest.mag}` : ""}・最大震度${intensityLabel(latest.maxi)}／関東${drawn}市町村`);
  } catch (error) {
    quakeIntensityLoaded = false;
    setStatus(`取得できません（${error?.message || "接続エラー"}）`, true);
  }
}

// ============================================================
// 🌧 アメダス実況（印西市の周囲）と降水短時間予報
// キキクルは「危険度の判定結果」で、いま何ミリ降っているかは分からない。
// 行動を決めるには実況の雨量が要るので、市内に観測点がない印西市の代わりに
// 周囲4地点（我孫子・佐倉・成田・船橋）の値を並べる。
// ============================================================
const AMEDAS_STATIONS = [
  { code: "45061", name: "我孫子" },
  { code: "45116", name: "佐倉" },
  { code: "45121", name: "成田" },
  { code: "45106", name: "船橋" }
];
let amedasTimer = null;

function amedasValue(entry, key) {
  const value = entry?.[key];
  // [値, 品質フラグ] の形。品質フラグ0が正常値
  if (!Array.isArray(value) || value[1] !== 0 || typeof value[0] !== "number") return null;
  return value[0];
}

function amedasClass(mmPerHour) {
  if (mmPerHour === null) return "";
  if (mmPerHour >= 50) return "is-extreme";
  if (mmPerHour >= 30) return "is-heavy";
  if (mmPerHour >= 10) return "is-moderate";
  return "";
}

async function refreshAmedas(manual) {
  const node = document.getElementById("amedas-content");
  const status = document.getElementById("amedas-status");
  if (!node) return;
  if (manual) node.innerHTML = '<div class="detail-empty">最新の観測値を取得中です。</div>';
  try {
    const timeText = await (await fetch(`https://www.jma.go.jp/bosai/amedas/data/latest_time.txt?_=${Date.now()}`, { cache: "no-store" })).text();
    const at = new Date(timeText.trim());
    if (Number.isNaN(at.getTime())) throw new Error("観測時刻を取得できません");
    const stamp = `${at.getFullYear()}${String(at.getMonth() + 1).padStart(2, "0")}${String(at.getDate()).padStart(2, "0")}${String(at.getHours()).padStart(2, "0")}${String(at.getMinutes()).padStart(2, "0")}00`;
    const response = await fetch(`https://www.jma.go.jp/bosai/amedas/data/map/${stamp}.json`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();

    const rows = AMEDAS_STATIONS.map(station => {
      const entry = data[station.code];
      return {
        name: station.name,
        h1: amedasValue(entry, "precipitation1h"),
        h24: amedasValue(entry, "precipitation24h"),
        m10: amedasValue(entry, "precipitation10m")
      };
    });
    const maxH1 = Math.max(...rows.map(r => (r.h1 === null ? -1 : r.h1)));

    node.innerHTML = `
      <div class="amedas-grid">
        ${rows.map(row => `
          <div class="amedas-item ${amedasClass(row.h1)}">
            <div class="amedas-name">${escapeHtml(row.name)}</div>
            <div class="amedas-main">${row.h1 === null ? "—" : escapeHtml(String(row.h1))}<span>mm/h</span></div>
            <div class="amedas-sub">24時間 ${row.h24 === null ? "—" : escapeHtml(String(row.h24))}mm ／ 10分 ${row.m10 === null ? "—" : escapeHtml(String(row.m10))}mm</div>
          </div>
        `).join("")}
      </div>
      <div class="amedas-note">印西市内に気象庁の雨量観測点がないため、周囲4地点の実況です。1時間30mm以上で橙、50mm以上で赤になります。</div>
    `;
    if (status) {
      status.textContent = `${formatDateTime(toDateTimeLocal(at.toISOString()))}時点 ・ 最大 ${maxH1 < 0 ? "—" : maxH1}mm/h`;
      status.classList.remove("is-error");
    }
  } catch (error) {
    node.innerHTML = '<div class="detail-empty">観測値を取得できませんでした。</div>';
    if (status) {
      status.textContent = `取得できません（${error?.message || "接続エラー"}）`;
      status.classList.add("is-error");
    }
  }
}

// 🌊 手賀沼の水位（2026-09-21）。CiDAO が千葉県のページを10分キャッシュで読み取って返す。
// 利根川は国の規約上取得しない（index.html にリンクと基準値だけ）。警告はこの地図の上だけに出す（SNSへは流さない）
const RIVER_STAGE = {
  danger: { label: "はんらん危険水位を超えています", short: "危険", cls: "is-danger" },
  caution: { label: "はんらん注意水位を超えています", short: "注意", cls: "is-caution" },
  standby: { label: "水防団待機水位を超えています", short: "待機", cls: "is-standby" },
  normal: { label: "平常", short: "平常", cls: "" },
  // 大和田機場の内水位・外水位には基準（待機・注意・危険）が決められていない。「平常」と言い切らない
  nostd: { label: "基準が決められていない観測所です", short: "基準なし", cls: "" },
  unknown: { label: "水位を取得できません", short: "不明", cls: "" }
};
// 観測から この時間を過ぎたら「古い」と添える（県のページの更新が止まったとき用）
const RIVER_STALE_MINUTES = 60;

// 凡例の帯はスマホで2段になり高さが変わるので、実際の高さの下に警告を置き、
// 地図の状態表示（.map-status）はさらにその下へずらす。警告を消したら CSS の位置に戻す
function placeRiverAlert() {
  const alertNode = document.getElementById("river-alert");
  const statusNode = document.getElementById("map-status");
  const legend = document.getElementById("map-legend");
  if (!alertNode) return;
  if (alertNode.hidden) {
    if (statusNode) statusNode.style.top = "";
    return;
  }
  alertNode.style.top = `${(legend?.offsetHeight || 36) + 6}px`;
  if (statusNode) statusNode.style.top = `${alertNode.offsetTop + alertNode.offsetHeight + 6}px`;
}
window.addEventListener("resize", placeRiverAlert);

const TEGANUMA_PAGE = "http://suibo.bousai.pref.chiba.lg.jp/bousaip/river/graph_90_0.html";

// 水位の目盛りバー。平常〜待機〜注意〜危険（印旛沼は計画高水位の0.2m手前〜計画高水位）を色帯で並べ、
// いまの水位の位置に印を付ける。範囲は「待機の1m下」から「最上位の基準の0.4m上」まで
function riverGaugeHtml(st, planMode) {
  const lv = st.levels || {};
  const top = planMode ? lv.planHigh : lv.danger;
  if (typeof top !== "number" || typeof lv.standby !== "number") return "";
  const dangerFrom = planMode ? Math.round((lv.planHigh - 0.2) * 100) / 100 : lv.danger;
  const min = lv.standby - 1;
  // 上限を超えて増水したときも印が端に張り付かないよう、いまの水位の0.3m上までは広げる
  const max = Math.max(top + 0.4, st.latest.level + 0.3);
  const pct = v => `${Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100)).toFixed(1)}%`;
  const cur = st.latest.level;
  const zones = [
    ["normal", min, lv.standby],
    ["standby", lv.standby, lv.caution ?? dangerFrom],
    ["caution", lv.caution ?? dangerFrom, dangerFrom],
    ["danger", dangerFrom, max]
  ].filter(([, from, to]) => typeof from === "number" && typeof to === "number" && to > from);
  const ticks = [
    ["待機", lv.standby],
    ["注意", lv.caution],
    [planMode ? "計画高" : "危険", top]
  ].filter(([, v]) => typeof v === "number");
  return `
    <div class="river-gauge" aria-hidden="true">
      <div class="river-gauge-bar">
        ${zones.map(([cls, from, to]) => `<span class="river-zone is-${cls}" style="left:${pct(from)};width:calc(${pct(to)} - ${pct(from)})"></span>`).join("")}
        ${ticks.map(([, v]) => `<span class="river-tick" style="left:${pct(v)}"></span>`).join("")}
        <span class="river-marker" style="left:${pct(cur)}"></span>
      </div>
      <div class="river-gauge-labels">
        ${ticks.map(([name, v]) => `<span style="left:${pct(v)}">${escapeHtml(name)}<br>${escapeHtml(v.toFixed(2))}</span>`).join("")}
      </div>
    </div>`;
}

// 1つの観測所のカードと、警告帯に使う情報（注意・危険のときだけ）を作る。
// 印旛沼ははんらん危険水位が無いので、計画高水位の0.2m手前からを「危険」とし（CBIの目安・API側で判定）、
// 「計画高水位まであと○m」を出す（2026-09-21 事業主決定＝A案）
function riverStationView(st) {
  const planMode = st.levels?.danger == null && typeof st.levels?.planHigh === "number";
  const stage = RIVER_STAGE[st.stage] || RIVER_STAGE.unknown;
  const label = planMode && st.stage === "danger"
    ? `計画高水位（${st.levels.planHigh}m）に近づいています`
    : stage.label;
  const at = new Date(st.latest.time);
  const ageMin = Math.round((Date.now() - at.getTime()) / 60000);
  const stale = ageMin > RIVER_STALE_MINUTES;
  const hhmm = `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
  const ch = st.change1h;
  const change = typeof ch === "number"
    ? `<span class="river-change ${ch > 0 ? "is-up" : ch < 0 ? "is-down" : ""}">${ch > 0 ? "▲" : ch < 0 ? "▼" : "±"}${escapeHtml(Math.abs(ch).toFixed(2))}m<small>/1時間</small></span>`
    : "";
  const remainShort = planMode && typeof st.toPlanHigh === "number"
    ? (st.toPlanHigh > 0 ? `計画高水位まで${st.toPlanHigh.toFixed(2)}m` : "計画高水位超え")
    : "";
  const html = `
    <div class="river-item ${stage.cls}">
      <div class="river-head">
        <span class="river-name">${escapeHtml(st.name)}</span>
        <b class="river-badge">${escapeHtml(stage.short)}</b>
      </div>
      <div class="river-main">${escapeHtml(st.latest.level.toFixed(2))}<span>m</span>${change}</div>
      <div class="river-sub">${escapeHtml(label)}${remainShort ? `<b class="river-remain">${escapeHtml(remainShort)}</b>` : ""}</div>
      ${riverGaugeHtml(st, planMode)}
      <div class="river-foot">${escapeHtml(hhmm)}観測${stale ? `<span class="river-stale">（${ageMin}分前の値）</span>` : ""}・${escapeHtml(st.manager || "")}・<a href="${escapeHtml(st.sourceUrl || TEGANUMA_PAGE)}" target="_blank" rel="noreferrer">県のグラフ ↗</a>${planMode ? "<br>危険水位の設定がないため、計画高水位の0.2m手前から赤（CBIの目安）" : ""}</div>
    </div>`;
  const warning = st.stage === "danger" || st.stage === "caution"
    ? {
        severe: st.stage === "danger",
        name: st.name,
        value: `${st.latest.level.toFixed(2)}m`,
        // 帯の札は短く（詳しい文は水位欄）
        note: remainShort ? remainShort.replace("計画高水位まで", "計画高まで") : (st.stage === "danger" ? "危険水位超え" : "注意水位超え"),
        text: `${st.name} ${st.latest.level.toFixed(2)}m ${remainShort || (st.stage === "danger" ? "危険水位超え" : "注意水位超え")}${stale ? "（古い値）" : ""}`
      }
    : null;
  return { html, warning, at, stale };
}

// 沼へ入ってくる川（高崎川・鹿島川）と、沼から水を出す先（長門川・大和田機場）の行。
// 沼のカードより小さく、1行で「川の名前・いまの水位・向き・基準との関係」が読めるようにする（2026-09-24）
function riverFlowRow(st) {
  const stage = RIVER_STAGE[st.stage] || RIVER_STAGE.unknown;
  const at = new Date(st.latest.time);
  const ageMin = Math.round((Date.now() - at.getTime()) / 60000);
  const stale = ageMin > RIVER_STALE_MINUTES;
  const hhmm = `${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
  const arrow = st.trend === "up" ? "▲上がっている" : st.trend === "down" ? "▼下がっている" : "±横ばい";
  const arrowCls = st.trend === "up" ? "is-up" : st.trend === "down" ? "is-down" : "";
  const caution = typeof st.levels?.caution === "number" ? `注意水位 ${st.levels.caution.toFixed(2)}m` : "";
  const html = `
    <div class="river-flow-row ${stage.cls}">
      <div class="river-flow-name">${escapeHtml(st.river || st.name)}<small>${escapeHtml(st.name)}</small></div>
      <div class="river-flow-value">${escapeHtml(st.latest.level.toFixed(2))}<span>m</span><b class="river-flow-trend ${arrowCls}">${escapeHtml(arrow)}</b></div>
      <div class="river-flow-state"><b class="river-badge">${escapeHtml(stage.short)}</b>${caution ? `<small>${escapeHtml(caution)}</small>` : ""}</div>
      <div class="river-flow-note">${escapeHtml(st.note || "")}${st.note ? "・" : ""}${escapeHtml(hhmm)}観測${stale ? `<span class="river-stale">（${ageMin}分前の値）</span>` : ""}・${escapeHtml(st.manager || "")}・<a href="${escapeHtml(st.sourceUrl || TEGANUMA_PAGE)}" target="_blank" rel="noreferrer">県のグラフ ↗</a></div>
    </div>`;
  return { html, at, stale };
}

// 手賀沼・西印旛沼・北印旛沼の欄を描き、警告の配列（危険を先に）を返す
function renderLakes(node, status, data) {
  const all = (data.stations || []).filter(st => st?.latest);
  const list = all.filter(st => (st.role || "lake") === "lake");
  const inflow = all.filter(st => st.role === "inflow");
  const outflow = all.filter(st => st.role === "outflow");
  if (!list.length) {
    node.innerHTML = `<div class="detail-empty">沼の水位を取得できませんでした。千葉県のページで確認してください。<br><a href="http://suibo.bousai.pref.chiba.lg.jp/" target="_blank" rel="noreferrer">千葉県 雨量・水位情報 ↗</a></div>`;
    if (status) {
      status.textContent = "沼の水位を取得できません";
      status.classList.add("is-error");
    }
    return [];
  }
  // カードも警告帯と同じ並び（危険→注意→…、同じ段階なら西印旛沼→手賀沼→北印旛沼）
  const stageRank = { danger: 0, caution: 1, standby: 2, normal: 3, unknown: 4 };
  const nameOrder = ["西印旛沼", "手賀沼", "北印旛沼"];
  list.sort((a, b) => (stageRank[a.stage] ?? 4) - (stageRank[b.stage] ?? 4) || nameOrder.indexOf(a.name) - nameOrder.indexOf(b.name));
  const views = list.map(riverStationView);
  const inflowViews = inflow.map(riverFlowRow);
  const outflowViews = outflow.map(riverFlowRow);
  const failed = (data.errors || []).filter(e => !/^利根川/.test(e));
  node.innerHTML = `
    ${inflowViews.length ? `<div class="river-flow is-inflow">
      <div class="river-flow-title">⬇ 沼に入ってくる川（上流）</div>
      ${inflowViews.map(v => v.html).join("")}
    </div>` : ""}
    <div class="river-list">${views.map(v => v.html).join("")}</div>
    ${outflowViews.length ? `<div class="river-flow is-outflow">
      <div class="river-flow-title">⬆ 沼から水を出す先</div>
      ${outflowViews.map(v => v.html).join("")}
      <div class="river-note">長門川は利根川の水位が高いと流せなくなり、大和田機場は東京湾が満潮だと出しにくくなります。排水機場のポンプが何台動いているかは公表されていないため、ここには出せません。</div>
    </div>` : ""}
    ${failed.length ? `<div class="river-note is-error">取得できなかった観測所：${escapeHtml(failed.map(e => e.split(":")[0]).join("・"))}</div>` : ""}
    <div class="river-note">出典：<a href="${escapeHtml(data.source?.url || "http://suibo.bousai.pref.chiba.lg.jp/")}" target="_blank" rel="noreferrer">${escapeHtml(data.source?.name || "千葉県 水防情報")} ↗</a>（CBIが読み取って表示・0.00と欠測は除外）。印旛沼の「危険」はCBIの目安です。避難の判断は印西市の避難情報に従ってください。</div>
  `;
  const allViews = [...views, ...inflowViews, ...outflowViews];
  const latestAt = allViews.reduce((m, v) => (v.at > m ? v.at : m), views[0].at);
  const anyStale = allViews.some(v => v.stale);
  if (status) {
    status.textContent = `${formatDateTime(toDateTimeLocal(latestAt.toISOString()))}観測${anyStale ? "（一部の観測所の更新が止まっている可能性）" : ""}`;
    status.classList.toggle("is-error", anyStale);
  }
  // 危険を先、同じなら西印旛沼→手賀沼→北印旛沼（避難指示の出ている印旛沼を先頭に）
  const order = ["西印旛沼", "手賀沼", "北印旛沼"];
  return views.map(v => v.warning).filter(Boolean)
    .sort((a, b) => Number(b.severe) - Number(a.severe) || order.indexOf(a.name) - order.indexOf(b.name));
}

// 利根川の指定河川洪水予報（気象庁）。null＝取得失敗、[]＝発表なし
function renderToneFlood(data) {
  const node = document.getElementById("river-flood");
  if (!node) return null;
  const list = data.floodForecasts;
  if (!Array.isArray(list)) {
    node.innerHTML = '<div class="river-flood-none is-error">利根川の洪水予報を取得できませんでした。<a href="https://www.jma.go.jp/bosai/flood/" target="_blank" rel="noreferrer">気象庁 指定河川洪水予報 ↗</a>で確認してください。</div>';
    return null;
  }
  if (!list.length) {
    node.innerHTML = '<div class="river-flood-none">利根川に洪水予報（氾濫注意・警戒・危険・発生）は出ていません。</div>';
    return null;
  }
  node.innerHTML = list.map(f => `
    <div class="river-flood-item ${f.level >= 4 ? "is-danger" : "is-caution"}">
      <div class="river-flood-head"><b class="river-badge">レベル${escapeHtml(String(f.level))}</b>${escapeHtml(f.area)} ${escapeHtml(f.kindName.replace(/^レベル.?/, ""))}</div>
      <div class="river-flood-text">${escapeHtml(f.mainText || f.headline)}</div>
      <div class="river-flood-meta">${escapeHtml(formatDateTime(toDateTimeLocal(new Date(f.reportedAt).toISOString())))} 発表 ／ <a href="${escapeHtml(f.sourceUrl)}" target="_blank" rel="noreferrer">気象庁 ↗</a></div>
    </div>
  `).join("");
  const top = list[0];
  return {
    severe: top.level >= 4,
    name: top.area,
    value: `レベル${top.level}`,
    note: top.kindName.replace(/^レベル.?/, ""),
    text: `${top.area} レベル${top.level} ${top.kindName.replace(/^レベル.?/, "")}（${new Date(top.reportedAt).getHours()}:${String(new Date(top.reportedAt).getMinutes()).padStart(2, "0")}発表）`
  };
}

async function refreshRiverLevel(manual) {
  const node = document.getElementById("river-content");
  const status = document.getElementById("river-status");
  const alertNode = document.getElementById("river-alert");
  const endpoint = APP_CONFIG.riverLevelEndpoint;
  if (!node || !endpoint) return;
  if (manual) node.innerHTML = '<div class="detail-empty">最新の水位を取得中です。</div>';
  try {
    const response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    riverWarnings = [...renderLakes(node, status, data), renderToneFlood(data)].filter(Boolean);
    renderMapAlert();
  } catch (error) {
    node.innerHTML = `<div class="detail-empty">水位を取得できませんでした。千葉県のページで確認してください。<br><a href="${TEGANUMA_PAGE}" target="_blank" rel="noreferrer">千葉県 水位グラフ:手賀沼 ↗</a></div>`;
    const flood = document.getElementById("river-flood");
    if (flood) flood.innerHTML = '<div class="river-flood-none is-error">利根川の洪水予報を取得できませんでした。<a href="https://www.jma.go.jp/bosai/flood/" target="_blank" rel="noreferrer">気象庁 指定河川洪水予報 ↗</a>で確認してください。</div>';
    if (status) {
      status.textContent = `取得できません（${error?.message || "接続エラー"}）`;
      status.classList.add("is-error");
    }
    // 取得できないときは警告を消さずに残すと誤解を生むので消す（カードに取得失敗を出している）
    riverWarnings = [];
    renderMapAlert();
  }
}

// ============================================================
// 📈 沼の水位 48時間の推移（2026-09-24・56c6ead0）
// 記録は CiDAO の disaster_river_levels（MAP が開かれたときだけ貯まる＝抜けがある）。
// 無料枠の呼び出し回数を増やさないよう、折りたたみを開いたときだけ読む。index.html は触らず、
// #river-content の直後に差し込む（#river-content は innerHTML で描き直されるので、その外に置く）
// ============================================================
const RIVER_HISTORY_LINES = [
  { id: "nishi-inbanuma", name: "西印旛沼", color: "#1d4ed8" },
  { id: "kita-inbanuma", name: "北印旛沼", color: "#c2410c" },
  { id: "teganuma", name: "手賀沼", color: "#2f855a" }
];
// 基準線（画面の水位欄と同じ値。印旛沼は計画高水位、手賀沼ははん濫危険水位）
const RIVER_HISTORY_REFS = [
  { level: 4.25, label: "印旛沼 計画高水位 4.25m", color: "#b91c1c" },
  { level: 2.80, label: "手賀沼 危険 2.80m", color: "#15803d" }
];
const RIVER_HISTORY_HOURS = 48;
let riverHistoryLoadedAt = 0;

function initRiverHistory() {
  const content = document.getElementById("river-content");
  if (!content || document.getElementById("river-history")) return;
  const box = document.createElement("details");
  box.id = "river-history";
  box.className = "river-tone river-history";
  box.innerHTML = `<summary class="river-tone-title">📈 沼の水位 ${RIVER_HISTORY_HOURS}時間の推移</summary><div id="river-history-body" class="river-history-body">開くと読み込みます。</div>`;
  content.insertAdjacentElement("afterend", box);
  box.addEventListener("toggle", () => {
    if (box.open && Date.now() - riverHistoryLoadedAt > 5 * 60 * 1000) loadRiverHistory();
  });
}

async function loadRiverHistory() {
  const body = document.getElementById("river-history-body");
  const endpoint = APP_CONFIG.riverLevelEndpoint;
  if (!body || !endpoint) return;
  body.textContent = "読み込み中…";
  try {
    const res = await fetch(`${endpoint}?history=1&hours=${RIVER_HISTORY_HOURS}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    riverHistoryLoadedAt = Date.now();
    body.innerHTML = renderRiverHistory(data.readings || []);
  } catch (error) {
    body.innerHTML = `<div class="detail-empty">推移を読み込めませんでした（${escapeHtml(error?.message || "接続エラー")}）。</div>`;
  }
}

function renderRiverHistory(readings) {
  const now = Date.now();
  const from = now - RIVER_HISTORY_HOURS * 3600 * 1000;
  const series = RIVER_HISTORY_LINES.map(line => ({
    ...line,
    points: readings
      .filter(r => r.station_id === line.id && Number.isFinite(r.level) && r.level > 0)
      .map(r => ({ t: Date.parse(r.observed_at), v: r.level }))
      .filter(p => p.t >= from)
      .sort((a, b) => a.t - b.t)
  })).filter(s => s.points.length);
  if (!series.length) return '<div class="detail-empty">まだ記録がありません（2026年9月24日から貯め始めました）。</div>';
  const all = series.flatMap(s => s.points);
  let lo = Math.min(...all.map(p => p.v));
  let hi = Math.max(...all.map(p => p.v));
  // 近い基準線は目盛りに入れる（0.6m以内）
  RIVER_HISTORY_REFS.forEach(r => { if (r.level > hi && r.level - hi < 0.6) hi = r.level; if (r.level < lo && lo - r.level < 0.6) lo = r.level; });
  const pad = Math.max(0.1, (hi - lo) * 0.08);
  lo -= pad; hi += pad;
  const W = 320, H = 190, L = 34, R = 8, T = 8, B = 22;
  const x = t => L + (t - from) / (now - from) * (W - L - R);
  const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const GAP = 40 * 60 * 1000; // 40分以上あいたら線を切る（誰も見ていない時間は記録が無い）
  const path = pts => pts.map((p, i) => `${i && p.t - pts[i - 1].t <= GAP ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const step = hi - lo > 2 ? 0.5 : hi - lo > 1 ? 0.25 : 0.1;
  const yTicks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) yTicks.push(v);
  const xTicks = [];
  const d0 = new Date(from); d0.setMinutes(0, 0, 0);
  for (let t = d0.getTime() + 3600 * 1000; t < now; t += 3600 * 1000) if (new Date(t).getHours() % 12 === 0) xTicks.push(t);
  const refs = RIVER_HISTORY_REFS.filter(r => r.level >= lo && r.level <= hi);
  const svg = `<svg class="river-history-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="沼の水位の推移">
    ${yTicks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#e2e8f0"/><text x="${L - 4}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#64748b">${v.toFixed(step < 0.25 ? 1 : 2)}</text>`).join("")}
    ${xTicks.map(t => { const d = new Date(t); return `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${T}" y2="${H - B}" stroke="#e2e8f0"/><text x="${x(t).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="9" fill="#64748b">${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}時</text>`; }).join("")}
    ${refs.map(r => `<line x1="${L}" x2="${W - R}" y1="${y(r.level).toFixed(1)}" y2="${y(r.level).toFixed(1)}" stroke="${r.color}" stroke-dasharray="4 3"/><text x="${W - R}" y="${(y(r.level) - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="${r.color}">${escapeHtml(r.label)}</text>`).join("")}
    ${series.map(s => `<path d="${path(s.points)}" fill="none" stroke="${s.color}" stroke-width="2"/>`).join("")}
  </svg>`;
  const legend = series.map(s => {
    const last = s.points[s.points.length - 1];
    const first = s.points[0];
    const diff = last.v - first.v;
    const d = new Date(last.t);
    return `<li><span class="river-history-swatch" style="background:${s.color}"></span>${escapeHtml(s.name)} <b>${last.v.toFixed(2)}m</b>（${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}）` +
      `<span class="river-history-diff">期間中 ${diff >= 0 ? "▲" : "▼"}${Math.abs(diff).toFixed(2)}m</span></li>`;
  }).join("");
  const firstAt = new Date(Math.min(...all.map(p => p.t)));
  return `${svg}<ul class="river-history-legend">${legend}</ul>
    <p class="river-note">記録は、この地図が開かれたときに10分ごとの値を貯めたものです。誰も開いていない時間は抜けるので、線が途切れます（最初の記録：${firstAt.getMonth() + 1}/${firstAt.getDate()} ${firstAt.getHours()}:${String(firstAt.getMinutes()).padStart(2, "0")}）。出典は千葉県 水防情報。0.00と欠測は除いています。</p>`;
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initRiverHistory);
else initRiverHistory();

// ============================================================
// 地図の上の警告帯（2026-09-21）
// 帯を増やすと地図が見えなくなるので、市の避難情報と水位を1本にまとめる。
// 1行＝1項目で、はみ出す分は「…」。市の避難情報は押すと全文と出典を開く。
// ✕ はこの端末だけ閉じる（内容が変われば再び出る）。全員から消すのは運営の「🗑 市民記録の管理」。
// ============================================================
let riverWarnings = [];
let evacAlertPayload = null;
let mapAlertExpanded = false;
// 警告帯を閉じた記録はこの画面を開いている間だけ持つ。再読み込み（F5）すれば出直す。
// 以前は sessionStorage に残していたため、F5 しても出てこなかった（2026-09-21 事業主指摘）
let mapAlertDismissed = "";

function mapAlertSignature() {
  return JSON.stringify([visibleEvacAlerts().map(a => a.publishedAt), riverWarnings.map(w => w.text), quakeFlashActive() ? quakeFlashSummary() : ""]);
}

// ---- 地震の速報を警告帯に出す（2026-10-29 事業主指示「地震情報反映遅すぎる」） ----
// 地図はこれまで気象庁の「震源・震度情報」（発生の約5分後）だけを待っていた。気象庁は
//   震度速報（約2.5分後）→ 震源に関する情報（約4分後）→ 震源・震度情報（約5分後）
// の順に出す（2026-10-29 00:07 千葉県北東部 M5.4 で実測）。P2P地震情報の WebSocket／履歴で先の2つを受け、
// 帯に「震度速報」、震源は地図に仮表示する。気象庁の詳細が届いたら正式な値に置き換わる。
// 緊急地震速報（秒単位）ではない。公式の発表が出るまでの時間は縮められない
let quakeFlash = null;
let quakeFlashExpanded = false;
let quakeProvisional = null;
const QUAKE_FLASH_MINUTES = 30;
const QUAKE_FLASH_INZAI_AREA = "千葉県北西部"; // 印西市を含む震度速報の区域（2026-10-29 の震源・震度情報で確認：印西市・成田市・白井市）
const QUAKE_FLASH_NEAR_PREFS = ["千葉県", "茨城県", "埼玉県", "東京都", "神奈川県", "栃木県", "群馬県"];
const P2P_SCALE_TO_JMA = { 10: "1", 20: "2", 30: "3", 40: "4", 45: "5-", 50: "5+", 55: "6-", 60: "6+", 70: "7" };
const JMA_BY_RANK = ["", "1", "2", "3", "4", "5-", "5+", "6-", "6+", "7"];

// P2P の時刻は「2026/10/29 00:07:00」（日本時間）
function p2pTimeMs(text) {
  return Date.parse(String(text || "").replace(/\//g, "-").replace(" ", "T").slice(0, 19) + "+09:00");
}

function quakeFlashActive() {
  if (!quakeFlash || !quakeFlash.relevant) return false;
  const age = Date.now() - quakeFlash.atMs;
  return age < QUAKE_FLASH_MINUTES * 60000 && age > -5 * 60000;
}

function quakeFlashClock(atMs) {
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" }).format(atMs);
}

// 印西市の周りの地震か：全国で震度5弱以上／近県で震度速報に載った／印西市から150km以内のM4以上
function quakeFlashRelevant(q) {
  if (q.maxRank >= 5) return true;
  if (q.areas.some(a => QUAKE_FLASH_NEAR_PREFS.includes(a.pref))) return true;
  return !!q.position && Number(q.mag) >= 4 && quakeDistanceKm(q.position, INZAI_CENTER) <= 150;
}

function quakeFlashSummary() {
  const q = quakeFlash;
  const top = q.areas.filter(a => a.rank === q.maxRank).slice(0, 2).map(a => a.name).join("・");
  let text = `${q.detail ? "地震" : "震度速報"} ${quakeFlashClock(q.atMs)}発生：最大震度${q.maxLabel || "確認中"}${top ? `（${top}）` : ""}`;
  if (q.detail) {
    text += q.detail.inzai ? `／印西市 震度${intensityLabel(q.detail.inzai)}` : "／印西市は震度1未満";
  } else if (q.inzaiLabel) {
    text += `／印西市を含む${QUAKE_FLASH_INZAI_AREA} 震度${q.inzaiLabel}`;
  } else {
    text += `／${QUAKE_FLASH_INZAI_AREA}は震度3未満（速報時点）`;
  }
  if (!q.detail) text += q.name ? `・震源 ${q.name}${q.mag ? ` M${q.mag}` : ""}（詳細確認中）` : "・震源は確認中";
  return text;
}

function quakeFlashDetailHtml() {
  const q = quakeFlash;
  const groups = new Map();
  q.areas.forEach(a => { if (!groups.has(a.rank)) groups.set(a.rank, []); groups.get(a.rank).push(a.name); });
  const rows = [...groups.entries()].sort((a, b) => b[0] - a[0])
    .map(([rank, names]) => `<div class="map-alert-item"><strong>震度${escapeHtml(intensityLabel(JMA_BY_RANK[rank]))}</strong><div>${escapeHtml(names.join("、"))}</div></div>`).join("");
  return `<div class="map-alert-kind">気象庁の震度速報・震源に関する情報を、P2P地震情報経由で受けてCBIが表示しています。気象庁の詳細（震源・震度情報）が出ると、正式な値に置き換わります。</div>
    ${rows}
    ${q.position ? `<button type="button" class="map-alert-reopen" data-map-alert="quakeOpen">🌍 地震の地図を開く</button>` : ""}
    <div class="map-alert-source">出典：<a href="https://www.jma.go.jp/bosai/map.html#contents=earthquake_map" target="_blank" rel="noreferrer">気象庁 地震情報 ↗</a>。緊急地震速報ではありません（発表は発生の約2〜3分後です）。</div>`;
}

// P2P地震情報（code 551）の1件を取り込む。震度速報＝区域ごとの震度、震源に関する情報＝震源・M、詳細＝観測点ごとの震度
function handleQuakeP2P(message) {
  const type = message?.issue?.type;
  if (!["ScalePrompt", "Destination", "DetailScale"].includes(type)) return;
  const eq = message.earthquake || {};
  const atMs = p2pTimeMs(eq.time);
  if (!Number.isFinite(atMs)) return;
  if (!quakeFlash || Math.abs(quakeFlash.atMs - atMs) > 90000) {
    if (quakeFlash && quakeFlash.atMs > atMs) return; // 古い地震の電文で新しいものを上書きしない
    quakeFlash = { atMs, areas: [], maxRank: 0, maxLabel: "", inzaiLabel: "", name: "", mag: "", position: null, detail: null, relevant: false };
    quakeFlashExpanded = false;
  }
  const q = quakeFlash;
  const scaleRank = scale => intensityRank(P2P_SCALE_TO_JMA[scale] || "");
  const maxRank = scaleRank(eq.maxScale);
  if (maxRank > q.maxRank) q.maxRank = maxRank;
  if (type === "ScalePrompt") {
    q.areas = (message.points || []).filter(p => p.addr).map(p => ({ pref: p.pref || "", name: p.addr, rank: scaleRank(p.scale) })).filter(a => a.rank > 0);
    q.areas.forEach(a => { if (a.rank > q.maxRank) q.maxRank = a.rank; });
    const mine = q.areas.find(a => a.pref === "千葉県" && a.name === QUAKE_FLASH_INZAI_AREA);
    q.inzaiLabel = mine ? intensityLabel(JMA_BY_RANK[mine.rank]) : "";
  }
  const h = eq.hypocenter || {};
  if (type !== "ScalePrompt" && h.name && Number.isFinite(h.latitude) && Math.abs(h.latitude) <= 90 && Number.isFinite(h.longitude) && Math.abs(h.longitude) <= 180) {
    q.name = h.name;
    q.mag = Number(h.magnitude) > 0 ? String(h.magnitude) : q.mag;
    q.position = { lat: h.latitude, lng: h.longitude, depthKm: Number(h.depth) >= 0 ? Number(h.depth) : null };
  }
  if (type === "DetailScale") {
    // 観測点ごとの震度。印西市内の観測点の最大が印西市の震度（観測点が無ければ震度1未満）
    const inzaiRank = (message.points || []).filter(p => String(p.addr || "").startsWith("印西市")).reduce((m, p) => Math.max(m, scaleRank(p.scale)), 0);
    q.detail = { inzai: JMA_BY_RANK[inzaiRank] || "", from: "p2p" };
  }
  q.maxLabel = q.maxRank ? intensityLabel(JMA_BY_RANK[q.maxRank]) : "";
  q.relevant = quakeFlashRelevant(q);
  if (q.position && q.relevant) {
    quakeBrowseKey = null; // 新しい地震が来たら、遡って見ていても最新へ戻す
    quakeProvisional = {
      at: new Date(q.atMs).toISOString(), atMs: q.atMs, name: q.name, mag: q.mag, maxi: JMA_BY_RANK[q.maxRank] || "",
      position: q.position, inzaiIntensity: q.detail ? q.detail.inzai : "", json: "", provisional: true,
      inzaiPending: !q.detail // 観測点ごとの震度が届くまでは、印西市の震度は「確認中」（記録なしではない）
    };
    mergeQuakeProvisional();
    renderQuakeLayer();
  }
  renderMapAlert();
}

// 気象庁の一覧に同じ地震の詳細（震源・震度情報）が載るまで、P2P の震源を仮に先頭へ置く
function mergeQuakeProvisional() {
  quakeEvents = quakeEvents.filter(e => !e.provisional);
  const p = quakeProvisional;
  if (!p) return;
  if (quakeJmaArchive.some(e => Math.abs(Date.parse(e.at) - p.atMs) < 90000)) { quakeProvisional = null; return; } // 気象庁の詳細が届いたので置き換え
  if (!quakeEvents[0] || Date.parse(quakeEvents[0].at) < p.atMs) quakeEvents.unshift(p);
}

// 気象庁の詳細が載ったら、帯の印西市の震度を気象庁の値にする
function applyQuakeFlashDetail(reports) {
  if (!quakeFlash) return;
  const r = reports.find(x => Math.abs(Date.parse(x.at) - quakeFlash.atMs) < 90000);
  if (!r) return;
  quakeFlash.detail = { inzai: findCityIntensity(r, "1223100"), from: "jma" };
  if (intensityRank(r.maxi) > 0) { quakeFlash.maxRank = intensityRank(r.maxi); quakeFlash.maxLabel = intensityLabel(r.maxi); }
  renderMapAlert();
}

// 開いたとき・画面に戻ったとき：直近30分の地震の電文を P2P の履歴から拾う（開く前に起きた地震の速報を出すため）
let quakeCatchUpAt = 0;
async function catchUpQuakeFlash() {
  const endpoint = String(APP_CONFIG.p2pQuakeHistoryEndpoint || "").trim();
  if (!endpoint || Date.now() - quakeCatchUpAt < 15000) return;
  quakeCatchUpAt = Date.now();
  try {
    // ⚠ cache: "no-store" にしない。CiDAO の取りまとめは配信側で15秒まとめているので、ブラウザ側も普通に取る
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const list = (await response.json()) || [];
    const all = (Array.isArray(list) ? list : []).filter(m => m?.code === 551);
    const cutoff = Date.now() - QUAKE_FLASH_MINUTES * 60000;
    all.filter(m => p2pTimeMs(m.earthquake?.time) >= cutoff).reverse().forEach(handleQuakeP2P);
    // 2026-11-26：WebSocket の代わり。初めて見た電文（震度速報以外）が来たら、気象庁の一覧を取り直す（WebSocket の受信と同じ動き）。
    // 開いた直後の1回目は「見た印」を付けるだけ（すでに一覧に載っている地震で取り直さない）
    const fresh = all.filter(m => {
      const id = m.id || m._id || `${m.issue?.time}|${m.issue?.type}`;
      if (quakeFeedSeen.has(id)) return false;
      quakeFeedSeen.add(id);
      return quakeFeedPrimed && m.issue?.type !== "ScalePrompt";
    });
    quakeFeedPrimed = true;
    if (fresh.length) refreshQuakeAfterPush(fresh[0].earthquake?.time);   // 新しい順なので先頭がいちばん新しい
  } catch (error) {
    console.warn("P2P地震情報の履歴を読めません", error);
  }
}
// 地震の速報の見張り（2026-11-26）。P2P の WebSocket は「同じ IP から2接続まで」で、携帯回線・同じ Wi-Fi の3人目以降に届かないため、
// CiDAO の取りまとめ（config の p2pQuakeHistoryEndpoint）を20秒ごとに読む。画面が裏にある間は読まない（表に戻ったときに visibilitychange で読む）。
// WebSocket を設定で戻した（p2pQuakeWsEndpoint が空でない）ときは、これまでどおり WebSocket に任せる。
const quakeFeedSeen = new Set();
let quakeFeedPrimed = false;
const QUAKE_FEED_POLL_MS = 20000;
setInterval(() => {
  if (document.hidden || String(APP_CONFIG.p2pQuakeWsEndpoint || "").trim()) return;
  catchUpQuakeFlash();
}, QUAKE_FEED_POLL_MS);
setInterval(() => { if (quakeFlash && !quakeFlashActive()) { quakeFlash = null; renderMapAlert(); } }, 60000);

// 発令中で、運営が消していないもの（新しい順）
function visibleEvacAlerts() {
  const list = evacAlertPayload && Array.isArray(evacAlertPayload.alerts) ? evacAlertPayload.alerts : [];
  return list.filter(a => !a.suppressed);
}

function evacAlertHead(alert) {
  const when = evacAlertTime(alert);
  const cause = evacAlertCause(alert);
  return `警戒レベル${alert.level}「${alert.label}」${cause ? `・${cause}` : ""}${alert.area ? `（${alert.area}）` : ""}${when ? ` ${when}` : ""}`;
}

// 何による避難情報かを放送の本文から読む（2026-09-22：気象庁の「警戒レベル相当」と混同されたため）
function evacAlertCause(alert) {
  const text = String(alert.message || "");
  if (/土砂/.test(text)) return "土砂災害のおそれによる";
  // 川・沼の名前は決め打ちにしない（2026-09-22 の放送は長門川・旧長門川・将監川だった）。
  // 本文から拾って先頭2つまで並べる。「印旛沼の水位上昇」「将監川の一部越水」など言い回しも変わる
  const waters = Array.from(new Set(text.match(/[^\s、。「」（）]{1,6}[川沼]/g) || []))
    .filter(name => !/^(この|その)/.test(name))
    .slice(0, 2);
  if (waters.length) {
    const how = /越水|氾濫|溢水/.test(text) ? "の越水による" : /水位|増水/.test(text) ? "の水位による" : "による";
    return `${waters.join("・")}${how}`;
  }
  if (/浸水|洪水/.test(text)) return "浸水のおそれによる";
  return "";
}

// 帯の見出し。市の避難情報（行動のレベル）であることと、何によるものかを先に書く
function evacAlertSummary(evacs) {
  const top = evacs.reduce((a, b) => (b.level > a.level ? b : a));
  const causes = Array.from(new Set(evacs.map(evacAlertCause).filter(Boolean)));
  // 「周辺の低い土地」と「印旛沼周辺の低い土地」のように、ほかに含まれる地域名は省く
  const areas = Array.from(new Set(evacs.map(a => a.area).filter(Boolean)))
    .filter((area, _, all) => !all.some(other => other !== area && other.includes(area)));
  // 川の名前が「長門川・旧長門川」と並ぶので、理由と地域の区切りは中黒を使わない
  const parts = [causes.join("／"), areas.join("／")].filter(Boolean).join(" ／ ");
  // 市の放送データが空になったあとは「参考」と断る（2026-09-24。解除を確認したわけではない）
  const stale = evacAlertPayload && evacAlertPayload.stale ? "【参考】" : "";
  return `${stale}印西市の${top.label}（警戒レベル${top.level}）${parts ? `：${parts}` : ""}${evacs.length > 1 ? ` 計${evacs.length}件` : ""}`;
}

// 「◯◯の放送以降、新しい放送はありません」。市の防災速報は災害が落ち着くと0件になる
function lastBroadcastNote(payload) {
  if (!payload || !payload.stale) return "";
  const at = String(payload.lastBroadcastAt || "").replace(/:\d\d$/, "");
  return `市の防災速報は現在0件です。${at ? `${at}の放送` : "最後の放送"}以降、新しい放送はありません（解除・閉鎖を確認したわけではありません）。`;
}

// 右の「印西市 警報・注意報」カードに、市の避難情報が出ている間だけ1行添える
let weatherAlertLevelNow = 0;
function updateEvacCardNote() {
  const node = document.getElementById("weather-warning-content");
  if (!node) return;
  let note = node.querySelector(".weather-warning-evac-note");
  const evacs = visibleEvacAlerts();
  if (!evacs.length) { note?.remove(); return; }
  if (!note) {
    note = document.createElement("button");
    note.type = "button";
    note.className = "weather-warning-evac-note";
    note.addEventListener("click", () => {
      mapAlertDismissed = "";
      mapAlertExpanded = true;
      renderMapAlert();
      document.getElementById("map-pane")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  if (node.firstChild !== note) node.prepend(note);
  const top = evacs.reduce((a, b) => (b.level > a.level ? b : a));
  const cause = Array.from(new Set(evacs.map(evacAlertCause).filter(Boolean))).join("／");
  const what = `市の${top.label}（警戒レベル${top.level}${cause ? `／${cause}` : ""}）`;
  note.textContent = weatherAlertLevelNow < top.level
    ? `📢 気象の危険度は下がっていますが、${what}は続いています。地図の上の赤い帯を見る →`
    : `📢 気象庁の警報とは別に、${what}が出ています。地図の上の赤い帯を見る →`;
}

function evacAlertTime(alert) {
  const m = String(alert.publishedAt || "").match(/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  return m ? `${Number(m[1])}/${Number(m[2])} ${Number(m[3])}:${m[4]}` : "";
}

function renderMapAlert() {
  const alertNode = document.getElementById("river-alert");
  if (!alertNode) return;
  updateEvacCardNote();
  const evacs = visibleEvacAlerts();
  let dismissed = "";
  dismissed = mapAlertDismissed;
  const quakeOn = quakeFlashActive();
  const hasAny = Boolean(evacs.length || riverWarnings.length || quakeOn);
  const show = hasAny && dismissed !== mapAlertSignature();
  // ✕で閉じても、警告が出ている間は小さな「表示する」ボタンを残す（2026-09-21：閉じたら戻せなかった）
  if (hasAny && !show) {
    const count = evacs.length + riverWarnings.length + (quakeOn ? 1 : 0);
    const severeClosed = evacs.some(a => a.level >= 4) || riverWarnings.some(w => w.severe) || (quakeOn && quakeFlash.maxRank >= 5);
    alertNode.hidden = false;
    alertNode.className = `river-alert is-collapsed ${severeClosed ? "is-danger" : "is-caution"}`;
    alertNode.innerHTML = `<button type="button" class="map-alert-reopen" data-map-alert="reopen">📢 警告 ${count}件（閉じています）　表示する</button>`;
    mapAlertExpanded = false;
    placeRiverAlert();
    return;
  }
  alertNode.hidden = !show;
  if (!show) {
    mapAlertExpanded = false;
    placeRiverAlert();
    if (inzaiFitDone) fitToInzai(true);
    return;
  }
  const severe = evacs.some(a => a.level >= 4) || riverWarnings.some(w => w.severe) || (quakeOn && quakeFlash.maxRank >= 5);
  alertNode.className = `river-alert ${severe ? "is-danger" : "is-caution"}`;
  const lines = [];
  if (quakeOn) {
    // 地震は一番上。押すと区域ごとの震度と出典を開く
    lines.push(`<button type="button" class="map-alert-line is-quake" data-map-alert="quake" aria-expanded="${quakeFlashExpanded}" title="気象庁の震度速報・震源に関する情報です（緊急地震速報ではありません）">🌍 ${escapeHtml(quakeFlashSummary())}</button>`);
    if (quakeFlashExpanded) lines.push(`<div class="map-alert-detail">${quakeFlashDetailHtml()}</div>`);
  }
  if (evacs.length) {
    // 何件出ていても1行。2件以上は「避難指示 2件」とまとめ、押すと1件ずつ開く
    const summary = evacAlertSummary(evacs);
    lines.push(`<button type="button" class="map-alert-line is-evac" data-map-alert="evac" aria-expanded="${mapAlertExpanded}" title="市が出す避難の呼びかけです（気象庁の警報・注意報の「警戒レベル相当」とは別）">📢 ${escapeHtml(summary)}</button>`);
    if (mapAlertExpanded) {
      lines.push(`<div class="map-alert-detail">
        <div class="map-alert-kind">市が出す避難の呼びかけ（行動の警戒レベル）です。気象庁の警報・注意報が下がっても、市が解除するまで続きます。</div>
        ${evacAlertPayload?.stale ? `<div class="map-alert-kind">⚠ ${escapeHtml(lastBroadcastNote(evacAlertPayload))}</div>` : ""}
        ${evacs.map(a => `<div class="map-alert-item"><strong>${escapeHtml(evacAlertHead(a))}</strong><div>${escapeHtml(a.message).replace(/\n/g, "<br>")}</div></div>`).join("")}
        <div class="map-alert-source">出典：<a href="${escapeAttribute(evacs[0].sourceUrl)}" target="_blank" rel="noreferrer">印西市防災速報（防災行政無線）↗</a>。CBIが読み取って表示しています。解除の放送があるか、発表から24時間たつと消えます。</div>
      </div>`);
    }
  }
  if (riverWarnings.length) {
    // 観測所ごとの札。スマホで切れないよう横に流す（危険が先・押すと水位欄へ）
    lines.push(`<button type="button" class="map-alert-line is-chips" data-map-alert="river" aria-label="${escapeAttribute(riverWarnings.map(w => w.text).join("、"))}">${riverWarnings.map(w => `<span class="map-alert-chip ${w.severe ? "is-danger" : "is-caution"}"><b>${escapeHtml(w.name || "")}</b>${escapeHtml(w.value || "")}${w.note ? `<small>${escapeHtml(w.note)}</small>` : ""}</span>`).join("")}</button>`);
  }
  alertNode.innerHTML = `<div class="map-alert-lines">${lines.join("")}</div>
    <button type="button" class="map-alert-close" data-map-alert="close" title="閉じる（再読み込みするか、内容が変われば再び出ます）" aria-label="警告を閉じる">✕</button>`;
  placeRiverAlert();
  if (inzaiFitDone && !mapAlertExpanded) fitToInzai(true);
}

function handleMapAlertClick(event) {
  const kind = event.target.closest?.("[data-map-alert]")?.dataset.mapAlert;
  if (kind === "evac") {
    mapAlertExpanded = !mapAlertExpanded;
    renderMapAlert();
  } else if (kind === "quake") {
    quakeFlashExpanded = !quakeFlashExpanded;
    renderMapAlert();
  } else if (kind === "quakeOpen") {
    // 地震の層を ON にして、仮表示の震源へ寄せる
    const box = document.querySelector('[data-overlay="quakes"]');
    if (box && !box.checked) box.click();
    if (quakeFlash?.position) map.flyTo([quakeFlash.position.lat, quakeFlash.position.lng], 8, { duration: 0.8 });
  } else if (kind === "river") {
    const riverPanel = document.getElementById("river-panel");
    expandRightSection(riverPanel);
    riverPanel?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (kind === "close") {
    mapAlertDismissed = mapAlertSignature();
    renderMapAlert();
  } else if (kind === "reopen") {
    mapAlertDismissed = "";
    renderMapAlert();
  }
}

async function refreshEvacAlert() {
  const endpoint = APP_CONFIG.evacAlertEndpoint;
  if (!endpoint) return;
  try {
    const response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    evacAlertPayload = await response.json();
    evacFetchState = { ok: true, at: Date.now(), lastOkAt: Date.now() };
  } catch {
    // 取れないときは前回の内容を残す（一時的な失敗で避難指示の帯が消えるのを避ける）。
    // ただし「取れていない」ことは状況の帯で必ず伝える（2026-10-25：502のとき何も出ず、避難情報なしに見えた）
    evacFetchState = { ok: false, at: Date.now(), lastOkAt: (evacFetchState && evacFetchState.lastOkAt) || 0 };
  }
  renderMapAlert();
  renderStatusStrip();
}

// 降水短時間予報（この先1時間の雨の予想）。実況の雨雲レーダーとは別配信
const rainForecastLayer = L.tileLayer("", {
  attribution: "気象庁 降水短時間予報",
  opacity: 0.55,
  maxNativeZoom: 10,
  maxZoom: 18,
  zIndex: 448,
  updateWhenIdle: true
});

async function refreshRainForecast(showLayer) {
  const status = document.getElementById("rain-forecast-status");
  try {
    const response = await fetch(`https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N2.json?_=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const times = await response.json();
    // 先頭が最も先の時刻。いまから約30分後の予想を出す（直近すぎると実況と変わらない）
    const candidates = (Array.isArray(times) ? times : []).filter(item => item?.elements?.includes("hrpns"));
    const target = candidates[Math.max(0, candidates.length - 7)] || candidates[0];
    if (!target) throw new Error("予報時刻がありません");
    rainForecastLayer.setUrl(`https://www.jma.go.jp/bosai/jmatile/data/nowc/${target.basetime}/none/${target.validtime}/surf/hrpns/{z}/{x}/{y}.png`, false);
    if (status) {
      status.textContent = `${formatJmaTime(target.validtime)}の予想`;
      status.classList.remove("is-error");
    }
    if (document.querySelector('[data-overlay="rainForecast"]')?.checked && !map.hasLayer(rainForecastLayer)) {
      rainForecastLayer.addTo(map);
    }
  } catch (error) {
    if (status) {
      status.textContent = "取得できません";
      status.classList.add("is-error");
    }
    if (showLayer) {
      const box = document.querySelector('[data-overlay="rainForecast"]');
      if (box) box.checked = false;
    }
  }
}

// ============================================================
// 🟠 地形の冠水リスク（面・仮設定）
// 窪地・相対的な低さ・集水・平坦さを合成した地形指標（0〜100）を面で塗る。
// 道路レイヤーと同じ元データ（map_grid.json の score）で、雨量は入っていない。
// 「CBI独自シミュレーション」は同じ score に雨量の係数を掛けたもので、
// こちらは係数を掛けない素の地形指標。順位はどちらも同じになる。
// 道路の下・ピンの下に来るよう専用ペイン（z-index 385）へ置く。
// ============================================================
const terrainRiskLayer = L.layerGroup();
let terrainRiskLoaded = false;

async function ensureTerrainRiskLayer() {
  if (terrainRiskLoaded) return;
  terrainRiskLoaded = true;
  const status = document.getElementById("terrain-risk-status");
  const setStatus = (text, isError) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("is-error", Boolean(isError));
  };
  setStatus("読み込み中（約1.9MB）");
  try {
    if (!map.getPane("terrainRiskPane")) {
      const pane = map.createPane("terrainRiskPane");
      pane.style.zIndex = "385";
      pane.style.pointerEvents = "none";
    }
    const response = await fetch("./simulation-data/map_grid.json", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const grid = await response.json();
    const scores = grid?.values?.score;
    if (!Array.isArray(scores)) throw new Error("地形データの形式を確認できません");

    // 低い→高い：青緑→黄→橙。研究用MAP（naisui.html）と同じ配色にそろえる
    const stops = [[0, [63, 142, 163]], [40, [242, 201, 76]], [100, [224, 123, 57]]];
    const ramp = value => {
      const x = Math.max(0, Math.min(100, value));
      for (let i = 1; i < stops.length; i += 1) {
        if (x <= stops[i][0]) {
          const [a, ca] = stops[i - 1];
          const [b, cb] = stops[i];
          const f = b === a ? 0 : (x - a) / (b - a);
          return [0, 1, 2].map(ch => Math.round(ca[ch] + (cb[ch] - ca[ch]) * f));
        }
      }
      return stops[stops.length - 1][1];
    };

    const canvas = document.createElement("canvas");
    canvas.width = grid.width;
    canvas.height = grid.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("このブラウザでは描画できません");
    const pixels = context.createImageData(grid.width, grid.height);
    let valid = 0;
    scores.forEach((value, index) => {
      if (value === null || !Number.isFinite(value)) return; // 欠測は透明のまま（0で埋めない）
      valid += 1;
      const rgb = ramp(value);
      pixels.data[index * 4] = rgb[0];
      pixels.data[index * 4 + 1] = rgb[1];
      pixels.data[index * 4 + 2] = rgb[2];
      pixels.data[index * 4 + 3] = 255;
    });
    if (!valid) throw new Error("有効な地形データがありません");
    context.putImageData(pixels, 0, 0);

    terrainRiskLayer.clearLayers();
    L.imageOverlay(canvas.toDataURL("image/png"), grid.bounds, {
      pane: "terrainRiskPane",
      opacity: 0.55,
      interactive: false,
      alt: "地形の冠水リスク（未校正の相対指標）"
    }).addTo(terrainRiskLayer);
    setStatus(`${valid.toLocaleString()}マス（100m格子）・未校正`);
  } catch (error) {
    terrainRiskLoaded = false;
    setStatus(`取得できません（${error?.message || "接続エラー"}）`, true);
  }
}

// ============================================================
// 🚗 道路の冠水リスク傾向（地形のみ・未校正）
// 国土地理院の標高から作った地形指標を、OSMの車道に割り当てて色分けしたもの。
// 排水能力・路面高・アンダーパスは未考慮で、通行できるかどうかではない。
// しきい値は未検証（status.json の road_impassable_threshold = UNVERIFIED）なので、
// 既定OFFにして、見たい人だけが出す扱いにしている（2026-09-07 B案）。
// 22,000本を超える線を描くので Canvas レンダラを使う（SVGでは重すぎる）。
// ============================================================
// 2026-09-21: 既定でONにしたため、実際の冠水記録（赤・青）より前に出ないよう薄く描く。
// 描画の上下は pane でも決めている（kansuiPane 450 ＞ passedRoadsPane 440 ＞ この線 400）が、
// 本数が22,902本あるので不透明のままだと赤い記録が視覚的に埋もれる
const ROAD_RISK_STYLE = [
  { color: "#2f8ba3", weight: 1.4, opacity: 0.4 },
  { color: "#e8b23a", weight: 1.4, opacity: 0.4 },
  { color: "#df7038", weight: 2.0, opacity: 0.45 },
  { color: "#8e44ad", weight: 3.0, opacity: 0.5 },
  { color: "#8a9099", weight: 1.2, opacity: 0.35, dashArray: "4 4" }
];
const roadRiskLayer = L.layerGroup();
let roadRiskLoaded = false;

async function ensureRoadRiskLayer() {
  if (roadRiskLoaded) return;
  roadRiskLoaded = true;
  const status = document.getElementById("road-risk-status");
  const setStatus = (text, isError) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("is-error", Boolean(isError));
  };
  setStatus("読み込み中（約0.6MB）");
  try {
    const response = await fetch("./simulation-data/road_risk.json", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const renderer = L.canvas({ padding: 0.3 });
    const quantize = payload.quantize || 100000;
    roadRiskLayer.clearLayers();
    (payload.lines || []).forEach(entry => {
      const cls = entry[0];
      let lat = entry[1], lon = entry[2];
      const points = [[lat / quantize, lon / quantize]];
      for (let i = 3; i < entry.length; i += 2) {
        lat += entry[i]; lon += entry[i + 1];
        points.push([lat / quantize, lon / quantize]);
      }
      L.polyline(points, Object.assign(
        { renderer, interactive: false, lineCap: "butt" },
        ROAD_RISK_STYLE[cls] || ROAD_RISK_STYLE[4]
      )).addTo(roadRiskLayer);
    });
    setStatus(`${(payload.lines || []).length.toLocaleString()}区間 ・ 地形モデル ${payload.model || ""}・未校正`);
  } catch (error) {
    roadRiskLoaded = false;
    setStatus(`取得できません（${error?.message || "接続エラー"}）`, true);
  }
}

// ============================================================
// 🚗 冠水した道路（みんつく千葉冠水マップ・市民の投稿）
// 有志プロジェクト「みんなでつくる千葉豪雨冠水道路マップ」に市民が投稿した、
// 令和8年8月千葉豪雨などで実際に冠水した道路。8月に冠水した道は同じ雨で再び冠水
// しやすく、そこを避けられれば車の水没・放置を減らせる。
// 取得は CiDAO 経由（先方サーバーへの負担を避けるため10分キャッシュ・印西市域のみ）。
// 投稿の受け付けは本家が行っているので、追加はリンク先でしてもらう。
// ============================================================
const kansuiLayer = L.layerGroup();
let kansuiLoaded = false;

let kansuiData = [];
let kansuiGeneratedAt = "";

function setKansuiStatus(text, isError) {
  const status = document.getElementById("kansui-status");
  if (!status) return;
  status.textContent = text;
  status.classList.toggle("is-error", Boolean(isError));
}

// 取得済みのデータから描き直す（「本日」「過去の実績」の絞り込みを反映する）。
// 対象日と同じ日の投稿は濃く太く、それ以前の実績は薄く細く描く（2026-09-21）
// 道路をなぞって記録した線なら、隣り合う点どうしは近い。1区間でも3km以上離れている線は、
// 地図を拡大しないまま2か所をタップした誤操作（またはいたずら）とみなして表示しない。
// 2026-09-21 の大雨の最中に、2点だけで27km・35kmの直線がみんつくに投稿され、地図を横切っていた。
// みんつくのデータは CBI のデータベースではないので「🗑 市民記録の管理」では消せない。そのための安全装置。
// 正常な線の最長は 2026-09-21 時点で 3.0km（15点）なので、区間3kmで切っても本物は落ちない
const KANSUI_MAX_SEGMENT_M = 3000;
let kansuiHiddenImplausible = 0;

function isImplausibleKansuiLine(path) {
  if (!Array.isArray(path) || path.length < 2) return false;
  for (let i = 1; i < path.length; i++) {
    if (L.latLng(path[i - 1]).distanceTo(L.latLng(path[i])) > KANSUI_MAX_SEGMENT_M) return true;
  }
  return false;
}

// 千葉県全域（6,000件超）を一度に描くとスマホで重いので、画面に見えている範囲（少しの余白つき）だけ描く。
// 描いた範囲の外へ動かしたときと、2段階以上拡大したときだけ描き直す（ポップアップを開いたときの小さな移動では描き直さない）。
// 県全体が見えるほど縮めたとき（ズーム KANSUI_TODAY_ONLY_BELOW 未満）は、対象日の投稿だけ描く
const KANSUI_TODAY_ONLY_BELOW = 10;
let kansuiRenderedBounds = null;
let kansuiRenderedZoom = null;
function renderKansuiLayer() {
  kansuiLayer.clearLayers();
  const view = map.getBounds().pad(0.15);
  kansuiRenderedBounds = view;
  kansuiRenderedZoom = map.getZoom();
  const todayOnly = kansuiRenderedZoom < KANSUI_TODAY_ONLY_BELOW;
  let drawn = 0;
  let shown = 0;
  let todayCount = 0;
  kansuiHiddenImplausible = 0;
  // 雨量でしぼり込み中は出さない。みんつくの投稿は雨量を持たず、出したままだと雨量で選ばれた線に見えるため（2026-09-29 中司さん指摘）
  // rainVerdictFilter の代入はファイル後方なので、初期化の早い段階では未定義（その間はしぼり込みなし）
  const rainFiltered = typeof rainVerdictFilter !== "undefined" && rainVerdictFilter && rainFilterActive();
  // いまの雨量に連動中（2026-11-10）は、直近3日間の投稿だけを出す（いま起きている冠水の投稿を、雨量の比較で消さない）
  const recentOnly = rainFiltered && Boolean(rainLive) && rainLive.mode === "now";
  if (rainFiltered && !recentOnly) {
    setKansuiStatus(`雨量でしぼり込み中のため非表示（投稿に雨量が無いため）・全${kansuiData.length}件`);
    return;
  }
  kansuiData.forEach(road => {
    if (isImplausibleKansuiLine(road.path)) { kansuiHiddenImplausible += 1; return; }
    const isToday = isTargetDayRecord(road.createdAt);
    if (isToday) todayCount += 1;
    if (!passesWhenFilter(road.createdAt)) return;
    if (recentOnly && !isRecentRainIso(road.createdAt)) return;
    shown += 1;
    if (!road.bounds) road.bounds = L.latLngBounds(road.path);
    if (!view.intersects(road.bounds)) return;
    if (todayOnly && !isToday) return;
    drawn += 1;
    // 赤＝入らない道。「通れた道（青）」と並べて見るため、通行止め記録と同じ赤に揃えている
    const shape = road.path.length === 1
      ? L.circleMarker(road.path[0], {
          pane: "kansuiPane", renderer: kansuiRenderer, radius: isToday ? 7 : 5, color: "#ffffff", weight: 2,
          fillColor: KANSUI_COLOR, fillOpacity: isToday ? 0.95 : 0.55
        })
      : L.polyline(road.path, {
          pane: "kansuiPane", renderer: kansuiRenderer, color: KANSUI_COLOR,
          weight: isToday ? 6 : 4, opacity: isToday ? 0.95 : 0.5
        });
    shape.bindPopup(
      `<strong>🔴 冠水した道路（市民の投稿）</strong><br>` +
      `投稿日 ${escapeHtml(formatDateTime(toDateTimeLocal(road.createdAt)) || "不明")}` +
      `（${escapeHtml(formatAgo(road.createdAt) || "")}）<br>` +
      `<span class="when-badge ${isToday ? "is-today" : "is-past"}">${isToday ? "対象日の投稿" : "過去の実績"}</span><br>` +
      `<span style="font-size:11px;">令和8年8月の豪雨などで冠水したと投稿された区間です。公式に確認された通行止めではありません。同じ雨で再び冠水するおそれがあるため、通行を避ける判断の参考にしてください。</span><br>` +
      `<a href="https://mintsuku-chiba-kansuimap.com/" target="_blank" rel="noreferrer">出典・投稿はこちら: みんなでつくる千葉豪雨冠水道路マップ</a>` +
      profileButtonHtml("kansui", road) +
      // 運営の合言葉がある端末だけ、いたずら・誤った投稿を CBI の地図から伏せるボタンを出す
      (moderationKey() && road.id != null
        ? `<br><button type="button" class="kansui-hide-btn" data-kansui-hide="${escapeAttribute(String(road.id))}">🗑 この投稿を地図から伏せる（運営）</button>`
        : "")
    );
    shape.addTo(kansuiLayer);
  });
  const filtered = shown !== kansuiData.length ? `${shown}件表示 / 全${kansuiData.length}件` : `${kansuiData.length}件`;
  const skipped = kansuiHiddenImplausible ? `・道路をなぞっていない線 ${kansuiHiddenImplausible}件は非表示` : "";
  const partial = (recentOnly ? "・いまの雨量に連動中は直近3日間の投稿だけ表示" : "")
    + (todayOnly ? `・縮小中は対象日の投稿だけ表示（拡大すると過去の投稿も出ます）` : `・画面の範囲の${drawn}件を表示中`);
  setKansuiStatus(`${filtered}（対象日 ${todayCount}件）${skipped}${partial}・ ${formatDateTime(toDateTimeLocal(kansuiGeneratedAt)) || ""}時点`);
}

map.on("moveend", () => {
  if (!map.hasLayer(kansuiLayer) || !kansuiData.length) return;
  const zoomedIn = kansuiRenderedZoom !== null && map.getZoom() - kansuiRenderedZoom >= 2;
  const crossedTodayOnly = kansuiRenderedZoom !== null && (kansuiRenderedZoom < KANSUI_TODAY_ONLY_BELOW) !== (map.getZoom() < KANSUI_TODAY_ONLY_BELOW);
  if (!zoomedIn && !crossedTodayOnly && kansuiRenderedBounds && kansuiRenderedBounds.contains(map.getBounds())) return;
  renderKansuiLayer();
});

async function ensureKansuiLayer() {
  if (kansuiLoaded) return;
  kansuiLoaded = true;
  const setStatus = setKansuiStatus;
  const endpoint = String(APP_CONFIG.kansuiEndpoint || "").trim();
  if (!endpoint) { setStatus("配信先が設定されていません", true); return; }
  setStatus("読み込み中");
  try {
    const response = await fetch(endpoint, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    kansuiData = (payload.roads || []).filter(road => Array.isArray(road.path) && road.path.length);
    kansuiGeneratedAt = payload.generatedAt || "";
    renderKansuiLayer();
  } catch (error) {
    kansuiLoaded = false;
    setStatus(`取得できません（${error?.message || "接続エラー"}）`, true);
  }
}

// ============================================================
// 🔵 通れた道（GPS記録）
// 閲覧者がスマホの位置情報で「いま通れた道」を記録し、赤（冠水した道路）と並べて見る。
// 色の濃さ＝記録の新しさ。6時間より前の記録は「冠水時に通れた実績」として薄い青で残す
// （消さない）。より強い雨では冠水しうるので「安全な道」とは書かない。
// 保存先は CiDAO（Supabase）。匿名で、端末の乱数IDと軌跡だけを送る。
// ============================================================
const KANSUI_COLOR = "#b8322c";
const PASSED_ROADS_KEY = "cbi-disaster-passed-roads-device-v1";
// 通れた道の濃さは「今回の大雨」の開始日時（サーバーの設定・運営が入れ替える）で分ける（2026-09-22 事業主判断）：
// 開始より後＝濃い青、前＝薄い青。その雨量を超えない限りほぼ通れる道なので、時間の経過では薄くしない。
// 段階は見出しの文言（いつ通れたか）にだけ使う
const PASSED_ROAD_COLOR = "#1565c0";
const PASSED_ROAD_TIERS = [
  { maxHours: 1, color: PASSED_ROAD_COLOR, weight: 5, label: "1時間以内に通れた道" },
  { maxHours: 3, color: PASSED_ROAD_COLOR, weight: 5, label: "3時間以内に通れた道" },
  { maxHours: 6, color: PASSED_ROAD_COLOR, weight: 5, label: "6時間以内に通れた道" },
  { maxHours: Infinity, color: PASSED_ROAD_COLOR, weight: 5, label: "冠水時に通れた実績" }
];
var passedEventStart = null; // サーバーの eventStart（ISO）。var：読み込み前に参照されても止まらないように
function isBeforeEvent(at) {
  const start = Date.parse(passedEventStart || "");
  const t = Date.parse(at || "");
  return Number.isFinite(start) && Number.isFinite(t) && t < start;
}
function eventStartLabel() {
  return passedEventStart ? formatDateTime(toDateTimeLocal(passedEventStart)) : "";
}
const passedRoadsLayer = L.layerGroup();
const passedRoadDraftLayer = L.layerGroup();
let passedRoadsLoaded = false;
let passedRoadsData = [];              // 読み込んだ記録（一覧の元）
const passedRoadShapes = new Map();    // id → 地図上の線・印（一覧から飛ぶため）

// 📡 SNSの通行情報（AI読み取り・未確認）（2026-09-25 事業主決定A）
// Threads・Instagram・Bluesky の巡回候補を CiDAO 側の AI が読み、「通れた／通れない／解除」と場所を取り出したもの。
// 一般向けの配信は確度 high・伏せていないものだけ。運営（合言葉あり）は ?all=1 で中・低・伏せた分も受け取り、確度を添えて表示する。
// 市民の記録（実線）と混ざらないよう、破線の輪＋絵文字の点で出す。
const snsRoadsLayer = L.layerGroup();
let snsRoadsLoaded = false;
let snsRoadsTimer = null;
let snsRoadsData = [];

// caution（通れるが支障あり）と理由（cause）は 2026-09-28 平時のために追加（事業主決定：道路・交通の困りごと）
const SNS_ROAD_KINDS = ["passed", "blocked", "cleared", "caution"];
function snsRoadKindOf(report) { return SNS_ROAD_KINDS.includes(report?.kind) ? report.kind : "blocked"; }
function snsRoadKindLabel(kind) { return kind === "passed" ? "通れた" : kind === "blocked" ? "通れない" : kind === "caution" ? "注意（通れるが支障あり）" : "通行止め解除"; }
const SNS_ROAD_CAUSES = {
  flood: { label: "冠水・浸水", glyph: "🌊" },
  construction: { label: "工事", glyph: "🚧" },
  accident: { label: "事故", glyph: "💥" },
  fallen_tree: { label: "倒木・落下物", glyph: "🌳" },
  damage: { label: "道路の傷み（陥没・段差など）", glyph: "🕳" },
  congestion: { label: "渋滞", glyph: "🚗" },
  // 2026-12-22 雪の日：路面の凍結（CiDAO の理由 ice）。?cause=ice で凍結だけを取り出せるので、あとで別の画面に分けられる
  ice: { label: "路面の凍結・積雪", glyph: "🧊" },
  other: { label: "その他", glyph: "⚠️" },
};
function snsRoadCauseLabel(cause) { return SNS_ROAD_CAUSES[cause]?.label || ""; }
// 印の中の絵は、理由が分かれば理由の絵（枠の色で通れる／通れないを分ける）、分からなければ従来どおり種類の絵
function snsRoadGlyph(kind, cause) {
  if (kind !== "passed" && kind !== "cleared" && SNS_ROAD_CAUSES[cause]) return SNS_ROAD_CAUSES[cause].glyph;
  return kind === "passed" ? "🔵" : kind === "blocked" ? "🚫" : kind === "caution" ? "⚠️" : "✅";
}
// sourceLabel：運営が管理画面に貼った、ネットで見かけた情報の出どころ（X・ニュース など。2026-12-22）
function snsRoadPlatformLabel(platform, sourceLabel) {
  if (sourceLabel) return sourceLabel;
  return platform === "web" ? "ネット" : platform === "threads" ? "Threads" : platform === "instagram" ? "Instagram" : platform === "bluesky" ? "Bluesky" : platform === "line_openchat" ? "LINEオープンチャット" : "SNS";
}

async function ensureSnsRoadsLayer(force) {
  const endpoint = String(APP_CONFIG.snsRoadReportsEndpoint || "").trim();
  const status = document.getElementById("sns-roads-status");
  if (!endpoint) { if (status) status.textContent = "配信先が設定されていません"; return; }
  if (snsRoadsLoaded && !force) return;
  snsRoadsLoaded = true;
  if (status) status.textContent = "読み込み中…";
  try {
    const key = moderationKey();
    let response = await fetch(key ? `${endpoint}?all=1` : endpoint, { cache: "no-store", headers: key ? { "x-moderation-key": key } : {} });
    // 合言葉が古いときは一般向けに切り替えて表示は止めない
    if (response.status === 403 && key) response = await fetch(endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    snsRoadsData = Array.isArray(payload.reports) ? payload.reports : [];
    await snapSnsRoadPoints();
    renderSnsRoads(); // 件数の表示も renderSnsRoads が書く
    clearInterval(snsRoadsTimer);
    snsRoadsTimer = cidaoPollInterval(() => { if (map.hasLayer(snsRoadsLayer)) ensureSnsRoadsLayer(true); }, 5 * 60 * 1000);
  } catch (error) {
    snsRoadsLoaded = false;
    if (status) status.textContent = "読み込めませんでした";
    console.error("SNS通行情報の読み込みに失敗:", error);
  }
}

// 地名の代表点（駅・町名の中心など）は道の上に乗らないので、150m以内に道路があれば最寄りの道路上へ寄せる（2026-09-25 事業主指摘）。
// 道から遠い点（沼の中心など）は寄せない。道路データは「なぞった線を道なりに直す」と同じ road_risk.json を使う
const SNS_ROAD_SNAP_MAX_M = 150;
const snsRoadShapes = new Map();   // id → marker（一覧から飛ぶため）
async function snapSnsRoadPoints() {
  const segments = await ensureRoadSnapData().catch(() => null);
  if (!segments) return;
  snsRoadsData.forEach(report => {
    if (report.snapped || !Number.isFinite(report.lat) || !Number.isFinite(report.lng)) return;
    const pad = 0.003; // 約300m四方だけ切り出す（全域を繋ぐと重い）
    const graph = buildLocalGraph(segments, { s: report.lat - pad, n: report.lat + pad, w: report.lng - pad, e: report.lng + pad });
    if (!graph.pos.size) { report.snapped = "none"; return; }
    const near = nearestGraphNode(graph, [report.lat, report.lng]);
    if (!near.key || near.distance > SNS_ROAD_SNAP_MAX_M) { report.snapped = "none"; return; }
    const p = graph.pos.get(near.key);
    report.rawLat = report.lat; report.rawLng = report.lng;
    report.lat = p[0]; report.lng = p[1];
    report.snapped = Math.round(near.distance);
  });
}

// 「通行止め解除」のSNS投稿が、市民の「通れない」記録の近くにあり記録より後なら、その記録の吹き出しに添える（2026-09-25 事業主決定）。
// AIの読み間違いで冠水した道が「通れる」に見えないよう、記録は消さず終了扱いにもしない。消すかどうかは運営が決める
const SNS_CLEARED_NEAR_M = 300;
function snsClearedNear(road) {
  const path = Array.isArray(road?.path) ? road.path : [];
  const since = Date.parse(road?.endedAt || "");
  if (!path.length || !snsRoadsData.length) return [];
  const isModerator = Boolean(moderationKey());
  const distToPath = (lat, lng) => {
    const k = 111320, c = Math.cos((lat * Math.PI) / 180);
    const xy = p => [(Number(p[1]) - lng) * k * c, (Number(p[0]) - lat) * k];
    let best = Infinity;
    for (let i = 0; i < path.length; i += 1) {
      const a = xy(path[i]);
      const b = xy(path[Math.min(i + 1, path.length - 1)]);
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(a[0] + t * dx, a[1] + t * dy));
    }
    return best;
  };
  return snsRoadsData.filter(report => {
    if (report.kind !== "cleared" || report.unlocated || (report.hidden && !isModerator)) return false;
    if (!Number.isFinite(report.lat) || !Number.isFinite(report.lng)) return false;
    const at = Date.parse(report.observedAt || report.postedAt || "");
    if (Number.isFinite(since) && !(at > since)) return false;
    return distToPath(report.lat, report.lng) <= SNS_CLEARED_NEAR_M;
  }).sort((a, b) => Date.parse(b.observedAt || b.postedAt || "") - Date.parse(a.observedAt || a.postedAt || "")).slice(0, 3);
}

function snsClearedNearHtml(road) {
  const hits = snsClearedNear(road);
  if (!hits.length) return "";
  const rows = hits.map(report => {
    const when = report.observedAt || report.postedAt;
    const sourceUrl = /^https:\/\//.test(String(report.sourceUrl || "")) ? report.sourceUrl : "";
    const conf = report.confidence && report.confidence !== "high" ? `・確度${report.confidence === "medium" ? "中" : "低"}（運営のみ）` : "";
    return `<br>・${escapeHtml(report.locationName || "場所不明")}　${escapeHtml(formatDateTime(toDateTimeLocal(when)) || "時刻不明")}（${escapeHtml(formatAgo(when))}）${escapeHtml(conf)}` +
      (sourceUrl ? ` <a href="${escapeAttribute(sourceUrl)}" target="_blank" rel="noopener noreferrer">元の投稿 ↗</a>` : "");
  }).join("");
  return `<div class="sns-cleared-near"><strong>✅ この近くで「通行止め解除」のSNS投稿があります（未確認）</strong>${rows}` +
    `<br><span style="font-size:11px;">AIが投稿を読み取ったもので、CBIや市の確認はありません。この記録は消していません。通る前に元の投稿や公式の情報で確かめてください。</span></div>`;
}

// ---------------------------------------------------------------------------
// 🔗 同じ場所・近い時間の「役所の発表・市民の記録・SNS」を互いに添える（防災MAPの平時化・段階3・2026-09-28 事業主決定A）
// ---------------------------------------------------------------------------
// 吹き出し（と位置のない通行止めの一覧の行）を開いたときにブラウザで計算するだけ。保存もAIも使わない。
// 位置のあるもの同士：線・点の間の距離が RELATED_NEAR_M 以内。位置のない役所の発表：橋・交差点・アンダーパスの名前か
// 市道・県道の路線名が、SNSの場所名・要約・引用か市民の記録のメモに含まれるとき（国道の番号だけは区間が長すぎるので使わない）。
// 時間：それぞれの「期間」（点なら1時刻）を前後 RELATED_WINDOW_MS 広げて重なるもの。同じ種類どうしは添えない。
const RELATED_NEAR_M = 300;
const RELATED_WINDOW_MS = 24 * 3600 * 1000;
const RELATED_MAX_PER_TYPE = 3;
const RELATED_TYPE_LABELS = { citizen: "市民の記録", sns: "SNSの投稿（AI読み取り・未確認）", office: "役所の発表" };

function relatedNormalize(text) {
  // 舟戸大橋と船戸大橋は同じ橋（SNSでも役所でも両方の書き方がある）
  return String(text || "").normalize("NFKC").replace(/\s+/g, "").replace(/舟戸/g, "船戸");
}

/** 役所の発表の路線名・場所から、名前で合わせる手がかり（橋・交差点・アンダーパス・市道/県道の路線名） */
function relatedNameTokens(text) {
  const s = relatedNormalize(text);
  const tokens = new Set();
  const roadRe = /(?:市道|県道|町道)[^、。()（）|]{2,20}?線/g;
  for (const m of s.matchAll(roadRe)) tokens.add(m[0]);
  // 路線名・国道番号を区切りに置き換えてから、橋などの名前を取る（「平賀線中平橋」のように路線名を巻き込まない）
  const rest = s.replace(roadRe, "|").replace(/国道\d+号(?:線|バイパス)?/g, "|");
  for (const m of rest.matchAll(/[一-龠々ァ-ヶー]{1,8}?(?:大橋|橋|交差点|アンダーパス|ガード)/g)) {
    if (m[0].length >= 3) tokens.add(m[0]);
  }
  return [...tokens];
}

function relatedTime(iso) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? t : null;
}

/** 添える候補の一覧（同じ形にそろえる）。path は [[lat,lng],…]、無ければ null（名前だけで合わせる） */
function relatedPool() {
  const isModerator = Boolean(moderationKey());
  const now = Date.now();
  const pool = [];
  (Array.isArray(passedRoadsData) ? passedRoadsData : []).forEach(road => {
    if ((road.hidden && !isModerator) || !Array.isArray(road.path) || !road.path.length) return;
    const blocked = road.kind === "blocked";
    const end = relatedTime(road.endedAt);
    pool.push({
      type: "citizen", key: `passed:${road.id}`, path: road.path,
      start: relatedTime(road.startedAt) ?? end, end,
      text: road.note || "",
      label: `${blocked ? "🚫 通れない" : "🔵 通れた"}${road.path.length > 1 ? "道" : "地点"}`,
      when: road.endedAt, focus: `passed:${road.id}`
    });
  });
  (Array.isArray(snsRoadsData) ? snsRoadsData : []).forEach(report => {
    if ((report.hidden && !isModerator) || report.unlocated) return;
    if (!Number.isFinite(report.lat) || !Number.isFinite(report.lng)) return;
    const at = relatedTime(report.observedAt || report.postedAt);
    const kind = snsRoadKindOf(report);
    pool.push({
      type: "sns", key: `sns:${report.id}`,
      path: Array.isArray(report.path) && report.path.length >= 2 ? report.path : [[report.lat, report.lng]],
      start: at, end: at,
      text: [report.locationName, report.summary, report.quote].filter(Boolean).join(" "),
      label: `📡 ${snsRoadKindLabel(kind)}（${report.locationName || "場所不明"}）${report.confidence && report.confidence !== "high" ? "・確度中/低（運営のみ）" : ""}`,
      when: report.observedAt || report.postedAt, focus: `sns:${report.id}`, url: report.sourceUrl
    });
  });
  const closures = [
    ...(Array.isArray(roadClosuresData?.active) ? roadClosuresData.active : []),
    ...(Array.isArray(roadClosuresData?.recentlyCleared) ? roadClosuresData.recentlyCleared : [])
  ];
  closures.forEach(item => {
    const path = Array.isArray(item.path) && item.path.length >= 2 ? item.path : null;
    const names = path ? [] : relatedNameTokens(`${item.road || ""} ${item.place || ""}`);
    if (!path && !names.length) return;
    pool.push({
      type: "office", key: `closure:${item.id}`, path, names,
      start: relatedTime(item.publishedAt || item.firstSeenAt), end: relatedTime(item.clearedAt) ?? now,
      text: `${item.road || ""} ${item.place || ""}`,
      label: `🚧 ${item.severity === "caution" ? "車線規制" : "通行止め"}：${roadClosureName(item)}（${roadClosureSourceName(item.sourceLabel)}）${item.clearedAt ? "・解除済み" : ""}`,
      when: item.publishedAt || item.firstSeenAt, url: item.url
    });
  });
  // 県の道路規制状況図の線は「いま規制中」の区間なので、直近24時間のものとして扱う
  const prefLines = prefKiseiData?.published && Array.isArray(prefKiseiData.lines) ? prefKiseiData.lines : [];
  prefLines.forEach((line, i) => {
    if (!Array.isArray(line.path) || line.path.length < 2) return;
    pool.push({
      type: "office", key: `pref:${i}`, path: line.path, names: [],
      start: now - RELATED_WINDOW_MS, end: now, text: "",
      label: `🚧 規制中の区間（千葉県の道路規制状況図・${prefKiseiData.asOf || "時点不明"}）`,
      when: null, url: prefKiseiData.pdfUrl || prefKiseiData.source?.pageUrl
    });
  });
  return pool;
}

/** 2本の線（点は1点の線）のいちばん近いところの距離（m）。長い線は間引いてから測る */
function relatedDistanceM(a, b) {
  const thin = p => p.length > 200 ? p.filter((_, i) => i % Math.ceil(p.length / 200) === 0 || i === p.length - 1) : p;
  const A = thin(a), B = thin(b);
  const lat0 = Number(A[0][0]);
  const k = 111320, c = Math.cos((lat0 * Math.PI) / 180);
  const xy = p => [Number(p[1]) * k * c, Number(p[0]) * k];
  const pa = A.map(xy), pb = B.map(xy);
  const pointToPath = (p, path) => {
    let best = Infinity;
    for (let i = 0; i < path.length; i += 1) {
      const s = path[i], e = path[Math.min(i + 1, path.length - 1)];
      const dx = e[0] - s[0], dy = e[1] - s[1];
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(s[0] + t * dx - p[0], s[1] + t * dy - p[1]));
    }
    return best;
  };
  let best = Infinity;
  pa.forEach(p => { best = Math.min(best, pointToPath(p, pb)); });
  pb.forEach(p => { best = Math.min(best, pointToPath(p, pa)); });
  return best;
}

function relatedTimesOverlap(a, b) {
  // 時刻の分からないもの（無いはず）は時間では絞らない
  if (a.start === null || b.start === null) return true;
  const aEnd = a.end ?? a.start, bEnd = b.end ?? b.start;
  return a.start - RELATED_WINDOW_MS <= bEnd && b.start - RELATED_WINDOW_MS <= aEnd;
}

/** self（relatedPool と同じ形）に関連するものを種類ごとに最大3件 */
function relatedFor(self) {
  const groups = { citizen: [], sns: [], office: [] };
  relatedPool().forEach(other => {
    if (other.type === self.type || other.key === self.key) return;
    if (!relatedTimesOverlap(self, other)) return;
    let reason = "";
    if (self.path && other.path) {
      const d = relatedDistanceM(self.path, other.path);
      if (d > RELATED_NEAR_M) return;
      reason = `約${Math.max(10, Math.round(d / 10) * 10)}m`;
    } else {
      // 片方が位置のない役所の発表：その名前が相手の文に含まれるか
      const office = self.path ? other : self;
      const target = self.path ? self : other;
      if (!office.names?.length) return;
      const hay = relatedNormalize(target.text);
      const hit = office.names.find(n => hay.includes(n));
      if (!hit) return;
      reason = `「${hit}」が一致`;
    }
    groups[other.type].push({ ...other, reason });
  });
  Object.values(groups).forEach(list => list.sort((x, y) => (y.end ?? y.start ?? 0) - (x.end ?? x.start ?? 0)));
  return groups;
}

/** 候補の一覧から key（"passed:ID" など）のものを探して関連を出す。見つからなければ空 */
function relatedHtmlFor(key) {
  try {
    const self = relatedPool().find(item => item.key === key);
    return self ? relatedHtml(self) : "";
  } catch (error) { console.warn("[related]", error); return ""; }
}

function relatedHtml(self) {
  let groups;
  try { groups = relatedFor(self); } catch (error) { console.warn("[related]", error); return ""; }
  const types = Object.keys(groups).filter(t => groups[t].length);
  if (!types.length) return "";
  const rows = types.map(type => {
    const list = groups[type];
    const items = list.slice(0, RELATED_MAX_PER_TYPE).map(item => {
      const when = item.when ? `${formatDateTime(toDateTimeLocal(item.when)) || ""}` : "";
      const url = /^https:\/\//.test(String(item.url || "")) ? item.url : "";
      return `<br>・${escapeHtml(item.label)}${when ? `　${escapeHtml(when)}` : ""}<span class="related-reason">（${escapeHtml(item.reason)}）</span>` +
        (item.focus ? ` <button type="button" class="related-focus" data-related-focus="${escapeAttribute(item.focus)}">地図で見る</button>` : "") +
        (url ? ` <a href="${escapeAttribute(url)}" target="_blank" rel="noopener noreferrer">出典 ↗</a>` : "");
    }).join("");
    const more = list.length > RELATED_MAX_PER_TYPE ? `<br><span class="related-reason">ほか${list.length - RELATED_MAX_PER_TYPE}件</span>` : "";
    return `<div class="related-type">${escapeHtml(RELATED_TYPE_LABELS[type])}${items}${more}</div>`;
  }).join("");
  return `<div class="related-box"><strong>🔗 同じ場所・近い時間の情報</strong>${rows}` +
    `<span class="related-note">場所（${RELATED_NEAR_M}m以内）と時間（前後24時間）が近いもの、または橋などの名前が同じものを自動で並べています。同じ出来事とは限りません。</span></div>`;
}

/** 吹き出しの「地図で見る」：市民の記録・SNSの印へ移って吹き出しを開く */
function focusRelated(focus) {
  const [type, id] = String(focus).split(/:(.+)/);
  if (type === "passed") { map.closePopup(); focusPassedRoad(passedRoadsData.find(r => String(r.id) === id)?.id ?? id); return; }
  if (type === "sns") {
    const report = snsRoadsData.find(r => String(r.id) === id);
    const shape = snsRoadShapes.get(id);
    map.closePopup();
    if (shape) { map.setView(shape.getLatLng(), Math.max(map.getZoom(), 16)); shape.openPopup(); return; }
    // しぼり込み（期間・凡例）で描かれていないときは場所へ移るだけ
    if (report) map.setView([report.lat, report.lng], Math.max(map.getZoom(), 16));
  }
}

document.addEventListener("click", event => {
  const button = event.target.closest?.("[data-related-focus]");
  if (!button) return;
  event.preventDefault();
  focusRelated(button.dataset.relatedFocus);
});

// 元の投稿を公式の埋め込みで見せる（2026-09-25 事業主決定：写真は転載せず、投稿者が消せば地図からも消える）。
// 許可するのは Instagram と Bluesky の埋め込み用アドレスだけ。吹き出しを開いたときに初めて読み込まれる
function snsRoadEmbedHtml(report) {
  const src = String(report.embedUrl || "");
  const isInstagram = /^https:\/\/www\.instagram\.com\/(p|reel|tv)\/[A-Za-z0-9_-]+\/embed\/$/.test(src);
  const isBluesky = /^https:\/\/embed\.bsky\.app\/embed\/did:[a-z0-9:._-]+\/app\.bsky\.feed\.post\/[A-Za-z0-9]+$/i.test(src);
  if (!isInstagram && !isBluesky) return "";
  return `<iframe class="sns-road-embed${isInstagram ? " is-instagram" : " is-bluesky"}" src="${escapeAttribute(src)}" loading="lazy" ` +
    `title="${escapeAttribute(snsRoadPlatformLabel(report.platform))}の元の投稿" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
}

// SNSの吹き出しは埋め込み（写真）で縦に長いので、地図の高さに合わせて抑えて中でスクロールさせる。
// 画面下の「通れない道を追加」の帯（約110px）に隠れないよう、自動で地図を動かすときの余白を下に広く取る
function snsRoadPopupOptions() {
  const h = map.getSize().y || 600;
  return {
    maxWidth: 340,
    maxHeight: Math.max(260, h - 200),
    autoPanPaddingTopLeft: L.point(20, 70),
    autoPanPaddingBottomRight: L.point(20, 130)
  };
}

// SNSの吹き出しを開いている間は、画面下の「通れない道／通れた道を追加」の帯を隠す（閉じれば戻る）。
// 帯は地図の上に重なっているため、吹き出しの下半分（元の投稿の写真）が隠れていた（2026-09-25 事業主指摘・2回目）
// ⚠ マーク由来でない吹き出し（L.popup().openOn(map)・_source なし）では hasLayer(undefined) が Leaflet 1.9.4 で例外になり、
// 以後の吹き出しが開けなくなる。2026-11-06 通知リンクの「すでに解除」の吹き出しで当たったので _source の有無を先に見る
map.on("popupopen", event => {
  if (event.popup?._source && snsRoadsLayer.hasLayer(event.popup._source)) document.body.classList.add("sns-popup-open");
});
map.on("popupclose", event => {
  if (event.popup?._source && snsRoadsLayer.hasLayer(event.popup._source)) document.body.classList.remove("sns-popup-open");
});

function focusSnsRoad(id) {
  const marker = snsRoadShapes.get(String(id));
  if (!marker) return;
  if (!map.hasLayer(snsRoadsLayer)) { snsRoadsLayer.addTo(map); const box = document.querySelector('[data-overlay="snsRoads"]'); if (box) box.checked = true; }
  map.setView(marker.getLatLng(), Math.max(map.getZoom(), 15));
  marker.openPopup();
}

function renderSnsRoads() {
  snsRoadsLayer.clearLayers();
  snsRoadShapes.clear();
  const isModerator = Boolean(moderationKey());
  // 同じ地点（覚えた地点など）に複数の投稿が置かれると重なって下の印が見えない（北須賀交差点に4件重なり、
  // 「解除」の印が通行止めの印の下に隠れた。2026-09-25 事業主指摘）。同じ座標の印は小さな輪に並べ、新しい投稿を上に描く
  const stackKey = r => `${Number(r.lat).toFixed(5)},${Number(r.lng).toFixed(5)}`;
  const ordered = snsRoadsData.slice().sort((a, b) => String(a.observedAt || a.postedAt || "").localeCompare(String(b.observedAt || b.postedAt || "")));
  // 同じ内容の投稿（同じ人が同じ文を何度も投稿したもの。船戸大橋の解除が3件並んだ。2026-09-25 事業主指摘）は
  // 1つの印にまとめ、いちばん早い投稿を代表にする。他は吹き出しに「同じ内容の投稿が他にN件」として添える
  const sameKey = r => `${r.kind}|${String(r.quote || r.summary || "").replace(/\s+/g, "")}|${stackKey(r)}|${r.hidden ? "h" : "v"}`;
  const groups = new Map();
  ordered.forEach(r => {
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) return;
    // 路面の凍結の書き込みは「🧊 凍結道路」の画面（ice-reports.js）にだけ出す（2026-12-22 事業主「通行止めではない」・決定A）。運営の一覧には残る
    if (r.cause === "ice") return;
    // 期間の外の投稿は代表にしない（古い代表が期間の外で消え、期間内の同じ投稿まで出なくなっていた。2026-09-28）
    if (!passesSnsWhenFilter(r.observedAt || r.postedAt)) return;
    const k = sameKey(r);
    if (!groups.has(k)) groups.set(k, { rep: r, others: [] }); else groups.get(k).others.push(r);
  });
  const stacks = new Map();
  groups.forEach(g => { stacks.set(stackKey(g.rep), (stacks.get(stackKey(g.rep)) || 0) + 1); });
  const stackSeen = new Map();
  let shown = 0;
  ordered.forEach(report => {
    if (report.cause === "ice") return;   // 凍結は「🧊 凍結道路」の画面だけ（上の groups と同じ。こちらは ordered を回すので別に外す）
    const group = groups.get(sameKey(report));
    if (group && group.rep !== report) {
      // 代表の印に相乗り（一覧から飛んだときは代表の吹き出しを開く）
      const repMarker = snsRoadShapes.get(String(group.rep.id));
      if (repMarker) snsRoadShapes.set(String(report.id), repMarker);
      return;
    }
    const sameOthers = group ? group.others : [];
    if (report.hidden && !isModerator) return;
    // 場所を決められず自動で伏せた点は、運営の地図にも出さない（座標が当てにならないため。一覧には残る）
    if (report.unlocated) return;
    // 「本日」「期間」のしぼり込みを効かせる（見た時刻、無ければ投稿時刻で判定。2026-09-25 事業主指摘）。
    // SNSは「過去の実績」では出さない（2026-09-28 事業主指示：古い投稿が残り続けるのはよくない。台風25号などを選べば出る）
    if (!passesSnsWhenFilter(report.observedAt || report.postedAt)) return;
    // 凡例の「通れない道」「通れた道」ボタンも効かせる。解除（通れるようになった）は「通れた道」に合わせる（2026-09-25 事業主指示）
    if (!passedKindFilter[report.kind === "blocked" || report.kind === "caution" ? "blocked" : "passed"]) return;
    if (!Number.isFinite(report.lat) || !Number.isFinite(report.lng)) return;
    const kind = snsRoadKindOf(report);
    const when = report.observedAt || report.postedAt;
    const timeLabel = report.observedAt ? "見た時刻" : "投稿時刻";
    const sourceUrl = /^https:\/\//.test(String(report.sourceUrl || "")) ? report.sourceUrl : "";
    const snapNote = Number.isFinite(report.snapped) ? `・約${report.snapped}m先の道路へ寄せた` : "";
    // 重なりの解消：同じ座標の n 件目を、半径 22px の輪の上に等間隔で並べる（1件だけならそのまま）
    const key = stackKey(report);
    const total = stacks.get(key) || 1;
    const order = stackSeen.get(key) || 0;
    stackSeen.set(key, order + 1);
    const angle = total > 1 ? (Math.PI * 2 * order) / total - Math.PI / 2 : 0;
    const offset = total > 1 ? [Math.round(Math.cos(angle) * 22), Math.round(Math.sin(angle) * 22)] : [0, 0];
    const stackNote = (total > 1 ? `<br><span style="font-size:11px;color:#53677b;">同じ地点に${total}件の投稿があるため、印を少しずらして並べています。</span>` : "") +
      (sameOthers.length ? `<br><span style="font-size:11px;color:#53677b;">同じ内容の投稿が他に${sameOthers.length}件あります（1つの印にまとめています）：${sameOthers.map(o => `<a href="${escapeAttribute(o.sourceUrl || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(formatDateTime(toDateTimeLocal(o.observedAt || o.postedAt)) || "")}</a>`).join("、")}</span>` : "");
    const marker = L.marker([report.lat, report.lng], {
      icon: L.divIcon({ className: "", html: `<div class="sns-road-marker is-${kind}${report.hidden ? " is-old" : ""}">${snsRoadGlyph(kind, report.cause)}</div>`, iconSize: [26, 26], iconAnchor: [13 - offset[0], 13 - offset[1]], popupAnchor: [offset[0], offset[1] - 12] }),
      title: `SNS：${report.locationName || ""} ${snsRoadKindLabel(kind)}${snsRoadCauseLabel(report.cause) ? `・${snsRoadCauseLabel(report.cause)}` : ""}（未確認）`,
      zIndexOffset: 300
    });
    const hasPath = Array.isArray(report.path) && report.path.length >= 2;
    const popupHtml =
      `<strong>📡 SNSの投稿：${snsRoadKindLabel(kind)}</strong><br>` +
      (kind === "passed" && report.cause === "ice" ? "路面：凍結していないとの書き込み<br>"
        : snsRoadCauseLabel(report.cause) ? `理由：${escapeHtml(snsRoadCauseLabel(report.cause))}<br>` : "") +
      `<span class="sns-road-unverified">AIが投稿を読み取ったもの・CBIや市の確認はありません</span><br>` +
      (report.summary ? `${escapeHtml(report.summary)}<br>` : "") +
      // 元の投稿（写真）は上の方に置く。下に置くと吹き出しが地図の下へはみ出し、画面下の「通れない道を追加」の帯に隠れた（2026-09-25 事業主指摘）
      snsRoadEmbedHtml(report) +
      (hasPath ? `区間：${escapeHtml(report.sectionLabel || "")}（破線・区間は投稿の地名から）<br>` : "") +
      `場所：${escapeHtml(report.locationName || "不明")}` +
      (report.locationBasis || snapNote ? `<span style="font-size:11px;color:#53677b;">（${escapeHtml(report.locationBasis || "")}${escapeHtml(snapNote)}）</span>` : "") + stackNote + `<br>` +
      `${timeLabel} ${escapeHtml(formatDateTime(toDateTimeLocal(when)) || "不明")}（${escapeHtml(formatAgo(when))}）` +
      (report.quote ? `<span class="sns-road-quote">「${escapeHtml(report.quote)}」</span>` : "<br>") +
      (report.imageNote ? `<span class="sns-road-image-note">📷 写真から読み取った手掛かり：${escapeHtml(report.imageNote)}</span>` : "") +
      (sourceUrl ? `出典：<a href="${escapeAttribute(sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(snsRoadPlatformLabel(report.platform, report.sourceLabel))}の投稿を開く ↗</a>` : "") +
      // LINEオープンチャットは API が無く、運営が読んだ書き込みを入れている。書いた人の名前は載せず、元の書き込みへのリンクも無い（2026-12-22）
      (!sourceUrl && report.platform === "line_openchat" ? "出典：地域の交通情報のLINEオープンチャットの書き込み（書いた人の名前は載せていません・リンクはありません）<br>" : "") +
      // ネットで見かけた情報を運営が管理画面に貼ったもの（X・ニュース など）。元の URL を入れなかったときはリンクなし
      (!sourceUrl && report.platform === "web" ? `出典：${escapeHtml(snsRoadPlatformLabel(report.platform, report.sourceLabel))}で見かけた書き込み（運営が確かめて載せています・書いた人の名前は載せていません）<br>` : "") +
      (isModerator && report.confidence !== "high" ? `<br><span class="sns-road-unverified">確度：${report.confidence === "medium" ? "中" : "低"}（運営だけに表示・一般には出ていません）</span>` : "") +
      (isModerator && report.hidden ? `<br><span class="sns-road-unverified">伏せています（一般には出ていません）</span>` : "") +
      (isModerator
        ? `<br><button type="button" class="kansui-hide-btn" data-sns-road-move="${escapeAttribute(String(report.id))}">📍 位置を直す（運営・地名を覚えさせる）</button>` +
          `<br><button type="button" class="kansui-hide-btn" data-sns-road-section="${escapeAttribute(String(report.id))}">📐 区間にする（運営・始点と終点を地図で指定）</button>` +
          `<br><button type="button" class="kansui-hide-btn" data-sns-road-hide="${escapeAttribute(String(report.id))}" data-sns-road-hidden="${report.hidden ? "1" : "0"}">${report.hidden ? "↩ 地図に戻す（運営）" : "🗑 この投稿を地図から伏せる（運営）"}</button>`
        : "") +
      `<br><span style="font-size:11px;">点は投稿が指す場所の目安です。いま通れるかどうかを保証するものではありません。元の投稿で確かめてください。</span>`;
    // 関連（市民の記録・役所の発表）は後から読み込まれることがあるので、開くたびに足す
    const snsPopup = () => popupHtml + relatedHtmlFor(`sns:${report.id}`);
    marker.bindPopup(snsPopup, snsRoadPopupOptions());
    // 「A〜B」の区間は、国道464号の道路の形に沿った破線でも出す（市民の記録＝実線と区別）
    if (hasPath) {
      L.polyline(report.path, {
        color: kind === "passed" ? "#1f6fd1" : kind === "cleared" ? "#2e8b57" : kind === "caution" ? "#e08a00" : "#c62828",
        weight: 5, opacity: report.hidden ? 0.35 : 0.8, dashArray: "8 8"
      }).bindPopup(snsPopup, snsRoadPopupOptions()).addTo(snsRoadsLayer);
    }
    marker.addTo(snsRoadsLayer);
    snsRoadShapes.set(String(report.id), marker);
    shown += 1;
  });
  // 件数は「いま地図に出ている数／全体」。SNSは既定で対象日の投稿だけなので、全体の数だけだと出ていない理由が分からない
  const status = document.getElementById("sns-roads-status");
  if (status) {
    const total = snsRoadsData.filter(r => !r.hidden && r.cause !== "ice").length;
    const scope = recordWhenFilter.label || (recordWhenFilter.from !== null || recordWhenFilter.to !== null ? "期間内" : snsRecentMode() ? "直近24時間" : "対象日");
    status.textContent = `${scope} ${shown}件／全${total}件（AI読み取り・未確認）`;
  }
}

// 「🗑 市民記録の管理」の中の SNS の節（運営）。確度と伏せ状態が分かり、地図で見る／元の投稿／伏せる・戻す ができる
async function loadSnsModerationList() {
  const box = document.getElementById("moderate-sns-list");
  const endpoint = String(APP_CONFIG.snsRoadReportsEndpoint || "").trim();
  const key = moderationKey();
  if (!box) return;
  if (!endpoint || !key) { box.innerHTML = "<p>合言葉が入力されていないため表示できません。</p>"; return; }
  box.innerHTML = "<p>読み込み中…</p>";
  try {
    await ensureSnsRoadsLayer(true);
    if (!snsRoadsData.length) { box.innerHTML = "<p>SNS由来の通行情報はまだありません。</p>"; return; }
    const confLabel = c => c === "high" ? "確度 高（公開中）" : c === "medium" ? "確度 中（運営のみ）" : "確度 低（運営のみ）";
    box.innerHTML = snsRoadsData.map(report => {
      const kind = snsRoadKindOf(report);
      const when = report.observedAt || report.postedAt;
      const sourceUrl = /^https:\/\//.test(String(report.sourceUrl || "")) ? report.sourceUrl : "";
      return `<div class="moderate-row ${report.hidden ? "is-hidden-row" : ""}">` +
        `<div><strong>${snsRoadGlyph(kind, report.cause)} ${escapeHtml(snsRoadKindLabel(kind))}${snsRoadCauseLabel(report.cause) ? `・${escapeHtml(snsRoadCauseLabel(report.cause))}` : ""}（SNS）</strong> ${escapeHtml(formatDateTime(toDateTimeLocal(when)) || "時刻不明")}` +
        `<span class="moderate-meta">${escapeHtml(report.locationName || "場所不明")}・${escapeHtml(snsRoadPlatformLabel(report.platform))}・${escapeHtml(confLabel(report.confidence))}` +
        `${report.summary ? "・" + escapeHtml(report.summary) : ""}${report.unlocated ? "・<em>場所を特定できず（地図に出ません）</em>" : report.hidden ? "・<em>伏せ済み</em>" : ""}</span></div>` +
        `<div class="moderate-row-buttons">` +
        (report.unlocated ? "" : `<button type="button" data-sns-focus="${escapeAttribute(String(report.id))}">地図で見る</button>`) +
        `<button type="button" data-sns-road-move="${escapeAttribute(String(report.id))}">${report.unlocated ? "📍 地図に置く" : "📍 位置を直す"}</button>` +
        (sourceUrl ? `<a class="moderate-link" href="${escapeAttribute(sourceUrl)}" target="_blank" rel="noopener noreferrer">元の投稿 ↗</a>` : "") +
        `<button type="button" class="${report.hidden ? "" : "is-danger"}" data-sns-road-hide="${escapeAttribute(String(report.id))}" data-sns-road-hidden="${report.hidden ? "1" : "0"}" data-sns-from-list="1">${report.hidden ? "戻す" : "伏せる"}</button>` +
        `</div></div>`;
    }).join("");
  } catch (error) {
    box.innerHTML = `<p class="is-error">取得できません（${escapeHtml(error?.message || "接続エラー")}）</p>`;
  }
}

// 運営：SNSの通行情報の位置を地図で直す／場所不明の投稿を地図に置く（2026-09-25 学習機能）。
// 地図をタップ（点はドラッグでも動く）→ 地名を入れて保存。「地名を覚える」なら次から同じ地名の投稿はそこに置かれ、
// 同じ地名で場所が決まらず伏せていた投稿も置き直される。「一般にも出す」なら確度を高にして公開する
let snsMoveState = null;
document.addEventListener("click", event => {
  const button = event.target.closest?.("[data-sns-road-move]");
  if (!button) return;
  startSnsRoadMove(button.dataset.snsRoadMove);
});

function startSnsRoadMove(id) {
  const report = snsRoadsData.find(r => String(r.id) === String(id));
  if (!report) return;
  cancelSnsRoadMove();
  map.closePopup();
  const modal = document.getElementById("moderate-modal");
  if (modal) modal.hidden = true;
  // 地名の初期値：道路名と「付近」を外し、区間（A〜B・AからB）なら始まりの地点だけにする（区間名を1地点として覚えさせない）
  const guess = String(report.locationName || "").replace(/^(国道\d+号線?|北千葉道路|県道\d+号線?)\s*/u, "")
    .split(/[～〜~、,]|から/u)[0].replace(/(付近|周辺|あたり)$/u, "").trim();
  const panel = document.createElement("div");
  panel.className = "sns-move-panel";
  panel.innerHTML =
    `<strong>📍 SNS投稿の位置を指定（運営）</strong>` +
    `<p class="sns-move-summary">${escapeHtml(report.summary || report.locationName || "")}</p>` +
    `<p class="sns-move-hint">地図をタップして位置を選んでください（点はドラッグで動かせます）。</p>` +
    `<label>地名 <input type="text" id="sns-move-name" maxlength="40" value="${escapeAttribute(guess)}" placeholder="例：台方、松崎インター"></label>` +
    `<label class="sns-move-check"><input type="checkbox" id="sns-move-learn" checked> この地名を覚える（次から同じ地名の投稿をここに置く）</label>` +
    `<label class="sns-move-check"><input type="checkbox" id="sns-move-publish" checked> 一般にも出す（運営が場所を確かめたので確度を「高」にする）</label>` +
    `<div class="sns-move-buttons"><button type="button" id="sns-move-save" disabled>保存</button><button type="button" id="sns-move-cancel">取消</button></div>`;
  document.querySelector(".map-pane")?.appendChild(panel) || document.body.appendChild(panel);
  snsMoveState = { report, panel, marker: null };
  const onMapClick = e => placeSnsMoveMarker(e.latlng);
  snsMoveState.onMapClick = onMapClick;
  map.on("click", onMapClick);
  if (!report.unlocated && Number.isFinite(report.lat)) placeSnsMoveMarker(L.latLng(report.lat, report.lng));
  panel.querySelector("#sns-move-cancel").addEventListener("click", cancelSnsRoadMove);
  panel.querySelector("#sns-move-save").addEventListener("click", saveSnsRoadMove);
}

function placeSnsMoveMarker(latlng) {
  if (!snsMoveState) return;
  if (!snsMoveState.marker) {
    snsMoveState.marker = L.marker(latlng, { draggable: true, zIndexOffset: 1000 }).addTo(map);
  } else {
    snsMoveState.marker.setLatLng(latlng);
  }
  snsMoveState.panel.querySelector("#sns-move-save").disabled = false;
}

function cancelSnsRoadMove() {
  if (!snsMoveState) return;
  map.off("click", snsMoveState.onMapClick);
  if (snsMoveState.marker) map.removeLayer(snsMoveState.marker);
  snsMoveState.panel.remove();
  snsMoveState = null;
}

async function saveSnsRoadMove() {
  if (!snsMoveState?.marker) return;
  const endpoint = String(APP_CONFIG.snsRoadReportsEndpoint || "").trim();
  let key = moderationKey();
  if (!endpoint || !key) return;
  const { report, panel, marker } = snsMoveState;
  const p = marker.getLatLng();
  const placeName = panel.querySelector("#sns-move-name").value.trim();
  const learn = panel.querySelector("#sns-move-learn").checked;
  const publish = panel.querySelector("#sns-move-publish").checked;
  if (learn && placeName.length < 2) { alert("覚えさせるときは地名を2文字以上入れてください"); return; }
  const button = panel.querySelector("#sns-move-save");
  button.disabled = true; button.textContent = "保存しています…";
  const send = k => fetch(`${endpoint}?id=${encodeURIComponent(report.id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json", "x-moderation-key": k },
    body: JSON.stringify({ move: { lat: p.lat, lng: p.lng, placeName, learn, publish } })
  });
  try {
    let response = await send(key);
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      key = askModerationKey();
      if (!key) throw new Error("合言葉が違います");
      response = await send(key);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error === "out_of_area" ? "地図の範囲の外です" : result.error || `HTTP ${response.status}`);
    cancelSnsRoadMove();
    await ensureSnsRoadsLayer(true);
    const extra = result.relocated ? `\n同じ地名の投稿を${result.relocated}件、あわせて地図に置きました。` : "";
    alert(`位置を保存しました。${result.learned ? `「${placeName}」を覚えました。` : ""}${extra}`);
    focusSnsRoad(report.id);
  } catch (error) {
    alert(`保存できませんでした（${error?.message || "接続エラー"}）`);
    button.disabled = false; button.textContent = "保存";
  }
}

// 運営：SNSの通行情報を「区間」（国道464号の道なりの線）にする（2026-09-25 事業主指示C）。
// 始点→終点の順に地図を2回タップ。地名を入れて「覚える」にすると、次から「A〜B」「AからB」の投稿は AI が自動で線にする
document.addEventListener("click", event => {
  const button = event.target.closest?.("[data-sns-road-section]");
  if (!button) return;
  if (!moderationKey()) return;
  startSnsRoadSection(button.dataset.snsRoadSection);
});

let snsSectionState = null;
function startSnsRoadSection(id) {
  const report = snsRoadsData.find(r => String(r.id) === String(id));
  if (!report) return;
  cancelSnsRoadMove();
  cancelSnsRoadSection();
  map.closePopup();
  const modal = document.getElementById("moderate-modal");
  if (modal) modal.hidden = true;
  // 地名の初期値：「A〜B」「AからB」なら A と B を入れる
  const core = String(report.locationName || "").replace(/^(国道\d+号線?|北千葉道路|旧道?\d*号線?|県道\d+号線?)\s*/u, "");
  const m = core.match(/^([^～〜~、,]+?)(?:[～〜~]|から)([^～〜~、,]+?)(?:まで|方面|区間)?$/u);
  const clean = v => String(v || "").replace(/(付近|周辺|あたり|方面)$/u, "").trim();
  const guessFrom = clean(m ? m[1] : core.split(/[～〜~、,]|から/u)[0]);
  const guessTo = clean(m ? m[2] : "");
  const panel = document.createElement("div");
  panel.className = "sns-move-panel";
  panel.innerHTML =
    `<strong>📐 SNS投稿を区間にする（運営）</strong>` +
    `<p class="sns-move-summary">${escapeHtml(report.summary || report.locationName || "")}</p>` +
    `<p class="sns-move-hint" id="sns-section-hint">地図を2回タップ：まず<strong>始点</strong>、次に<strong>終点</strong>。点はドラッグで動かせます。線は国道464号（北千葉道路・宗吾街道・旧道）の道なりに引かれます。</p>` +
    `<label>始点の地名 <input type="text" id="sns-section-from" maxlength="40" value="${escapeAttribute(guessFrom)}" placeholder="例：北須賀ローソン"></label>` +
    `<label>終点の地名 <input type="text" id="sns-section-to" maxlength="40" value="${escapeAttribute(guessTo)}" placeholder="例：吉高交差点"></label>` +
    `<label class="sns-move-check"><input type="checkbox" id="sns-section-learn" checked> この2つの地名を覚える（次から同じ言い回しの投稿を自動で線にする）</label>` +
    `<label class="sns-move-check"><input type="checkbox" id="sns-section-publish" checked> 一般にも出す（運営が区間を確かめたので確度を「高」にする）</label>` +
    `<div class="sns-move-buttons"><button type="button" id="sns-section-save" disabled>保存</button><button type="button" id="sns-section-cancel">取消</button></div>`;
  document.querySelector(".map-pane")?.appendChild(panel) || document.body.appendChild(panel);
  snsSectionState = { report, panel, markers: [], line: null };
  const onMapClick = e => placeSnsSectionMarker(e.latlng);
  snsSectionState.onMapClick = onMapClick;
  map.on("click", onMapClick);
  panel.querySelector("#sns-section-cancel").addEventListener("click", cancelSnsRoadSection);
  panel.querySelector("#sns-section-save").addEventListener("click", saveSnsRoadSection);
}

function placeSnsSectionMarker(latlng) {
  const st = snsSectionState;
  if (!st) return;
  if (st.markers.length >= 2) return;
  const index = st.markers.length;
  const marker = L.marker(latlng, { draggable: true, zIndexOffset: 1000, title: index === 0 ? "始点" : "終点",
    icon: L.divIcon({ className: "", html: `<div class="citizen-road-point citizen-road-handle"><span>${index === 0 ? "始" : "終"}</span></div>`, iconSize: [28, 28], iconAnchor: [14, 14] }) }).addTo(map);
  marker.on("drag dragend", drawSnsSectionPreview);
  st.markers.push(marker);
  drawSnsSectionPreview();
  const hint = st.panel.querySelector("#sns-section-hint");
  if (st.markers.length === 1) hint.textContent = "次に終点をタップしてください。";
  else { hint.textContent = "始点と終点を置きました。点はドラッグで直せます。「保存」で道なりの線にします。"; st.panel.querySelector("#sns-section-save").disabled = false; }
}

function drawSnsSectionPreview() {
  const st = snsSectionState;
  if (!st) return;
  if (st.line) { map.removeLayer(st.line); st.line = null; }
  if (st.markers.length === 2) {
    st.line = L.polyline(st.markers.map(m => m.getLatLng()), { color: "#1565c0", weight: 4, opacity: .7, dashArray: "6 8", interactive: false }).addTo(map);
  }
}

function cancelSnsRoadSection() {
  const st = snsSectionState;
  if (!st) return;
  map.off("click", st.onMapClick);
  st.markers.forEach(m => map.removeLayer(m));
  if (st.line) map.removeLayer(st.line);
  st.panel.remove();
  snsSectionState = null;
}

async function saveSnsRoadSection() {
  const st = snsSectionState;
  if (!st || st.markers.length < 2) return;
  const endpoint = String(APP_CONFIG.snsRoadReportsEndpoint || "").trim();
  let key = moderationKey();
  if (!endpoint || !key) return;
  const { report, panel } = st;
  const [a, b] = st.markers.map(m => m.getLatLng());
  const fromName = panel.querySelector("#sns-section-from").value.trim();
  const toName = panel.querySelector("#sns-section-to").value.trim();
  const learn = panel.querySelector("#sns-section-learn").checked;
  const publish = panel.querySelector("#sns-section-publish").checked;
  if (learn && (fromName.length < 2 || toName.length < 2)) { alert("覚えさせるときは、始点と終点の地名を2文字以上ずつ入れてください"); return; }
  const button = panel.querySelector("#sns-section-save");
  button.disabled = true; button.textContent = "保存しています…";
  const send = k => fetch(`${endpoint}?id=${encodeURIComponent(report.id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json", "x-moderation-key": k },
    body: JSON.stringify({ section: { from: { lat: a.lat, lng: a.lng, name: fromName }, to: { lat: b.lat, lng: b.lng, name: toName }, learn, publish } })
  });
  try {
    let response = await send(key);
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      key = askModerationKey();
      if (!key) throw new Error("合言葉が違います");
      response = await send(key);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const messages = { out_of_area: "地図の範囲の外です", no_route: result.hint || "2点を国道464号の道なりにつなげませんでした" };
      throw new Error(messages[result.error] || result.error || `HTTP ${response.status}`);
    }
    cancelSnsRoadSection();
    await ensureSnsRoadsLayer(true);
    alert(`区間「${result.section || ""}」として保存しました（${result.points || 0}点の線）。${result.learned ? `地名を${result.learned}件覚えました。` : ""}`);
    focusSnsRoad(report.id);
  } catch (error) {
    alert(`保存できませんでした（${error?.message || "接続エラー"}）`);
    button.disabled = false; button.textContent = "保存";
  }
}

// 運営：SNSの通行情報を伏せる／戻す（行は消さない）
document.addEventListener("click", async event => {
  const button = event.target.closest?.("[data-sns-road-hide]");
  if (!button) return;
  const hide = button.dataset.snsRoadHidden !== "1";
  // 伏せる理由は、似た投稿を AI が判定するときの「過去の判断例」になる（2026-09-25 学習機能）
  let reason = "";
  if (hide) {
    const answer = prompt("このSNSの通行情報を地図から伏せます（元の投稿は消えません。あとから戻せます）。\n理由の番号を入れてください。\n1：通行情報ではない\n2：場所が違う\n3：古い・重複\n4：その他", "1");
    if (answer === null) return;
    reason = { "1": "not_road", "2": "wrong_place", "3": "stale", "4": "other" }[String(answer).trim().normalize("NFKC")] || "other";
  }
  const endpoint = String(APP_CONFIG.snsRoadReportsEndpoint || "").trim();
  let key = moderationKey();
  if (!endpoint || !key) return;
  button.disabled = true;
  button.textContent = hide ? "伏せています…" : "戻しています…";
  const send = k => fetch(`${endpoint}?id=${encodeURIComponent(button.dataset.snsRoadHide)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json", "x-moderation-key": k }, body: JSON.stringify({ hidden: hide, reason })
  });
  try {
    let response = await send(key);
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      key = askModerationKey();
      if (!key) throw new Error("合言葉が違います");
      response = await send(key);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    map.closePopup();
    await ensureSnsRoadsLayer(true);
    if (button.dataset.snsFromList) loadSnsModerationList();
  } catch (error) {
    alert(`${hide ? "伏せられ" : "戻せ"}ませんでした（${error?.message || "接続エラー"}）`);
    button.disabled = false;
    button.textContent = hide ? "🗑 この投稿を地図から伏せる（運営）" : "↩ 地図に戻す（運営）";
  }
});

// 📋 記録の一覧（時間順）。並び順と種類で絞り、押すとその場所へ移動してポップアップを開く
function renderPassedRoadsList() {
  const list = document.getElementById("passed-roads-list");
  if (!list) return;
  const order = document.getElementById("passed-roads-sort")?.value || "desc";
  const filter = document.getElementById("passed-roads-filter")?.value || "all";
  const rows = passedRoadsData
    .filter(road => filter === "all" || road.kind === filter)
    .filter(passesRainFilter)
    .sort((a, b) => {
      const ta = new Date(a.endedAt).getTime() || 0;
      const tb = new Date(b.endedAt).getTime() || 0;
      return order === "asc" ? ta - tb : tb - ta;
    });
  if (!rows.length) {
    list.innerHTML = `<li class="passed-roads-empty">${passedRoadsData.length ? "該当する記録はありません" : "まだ記録がありません"}</li>`;
    return;
  }
  list.innerHTML = rows.map(road => {
    const old = passedRoadTier(road.endedAt).maxHours === Infinity;
    const what = road.kind === "blocked" ? "🚫" : "🔵";
    const rainNote = road.kind === "blocked" && road.rain ? `${rainVerdictOf(road).icon} ${rainVerdictOf(road).label}` : "";
    const desc = (road.kind === "blocked"
      ? (road.path.length === 1 ? "通れない地点" : `通れない道 約${Math.round(road.lengthM || 0)}m`)
      : (road.path.length === 1 ? "通れた地点" : `通れた道 約${Math.round(road.lengthM || 0)}m`)) + (rainNote ? `・${rainNote}` : "");
    const own = isOwnRecentPassedRoad(road.id);
    return `<li class="${old ? "pr-old" : ""}"><button type="button" data-passed-road="${escapeAttribute(String(road.id))}">` +
      `<span class="pr-kind">${what}</span><span><span class="pr-time">${escapeHtml(formatDateTime(toDateTimeLocal(road.endedAt)) || "時刻不明")}</span>` +
      `（${escapeHtml(formatAgo(road.endedAt))}）<span class="pr-meta">${escapeHtml(desc)}・${escapeHtml(road.source === "map" ? "地図で記録" : "GPS")}` +
      `${road.note ? "・" + escapeHtml(road.note) : ""}</span></span></button>` +
      (own ? `<button type="button" class="undo-link pr-undo" data-undo-id="${escapeAttribute(String(road.id))}">↩ 取り消す</button>` : "") +
      `</li>`;
  }).join("");
}

function focusPassedRoad(id) {
  let shape = passedRoadShapes.get(id);
  if (!shape) {
    // 一覧には出ていても、凡例で種類をOFFにしている・期間でしぼり込んでいると地図には描かれていない。
    // 以前はここで黙って終わっていたため「一覧から押しても飛ばない」状態だった（2026-09-23）
    const road = passedRoadsData.find(item => String(item.id) === String(id));
    if (!road) return;
    const kind = passedRoadKindOf(road);
    if (!passedKindFilter[kind]) {
      passedKindFilter[kind] = true;
      document.querySelector(`#map-legend [data-kind="${kind}"]`)?.setAttribute("aria-pressed", "true");
    }
    ensurePassedRoadsOverlayOn();
    renderPassedRoadsLayer();
    shape = passedRoadShapes.get(id);
    if (!shape) {
      // 期間のしぼり込みの外。その1本だけ描いて飛ぶ（しぼり込みを変えると消える）
      shape = passedRoadShape(road).addTo(passedRoadsLayer);
      passedRoadShapes.set(road.id, shape);
      setPassedRoadsStatus("しぼり込みの外の記録を1件だけ表示しています。しぼり込みを変えると消えます。");
    }
  }
  ensurePassedRoadsOverlayOn();
  const center = typeof shape.getLatLng === "function" ? shape.getLatLng() : shape.getBounds().getCenter();
  map.setView(center, Math.max(map.getZoom(), 16));
  document.getElementById("map")?.scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => shape.openPopup(), 300);
}

// 🖐 地図の長押し（PCは右クリック）で、後からその場所に記録する。
// 走行中は操作できないので、止まってから地図を拡大して付ける用途。時刻は記録者の申告。
const MAP_RECORD_MIN_ZOOM = 15;
let mapRecordPopup = null;

// 道路をタップしてなぞる。GPSの許可や長押しを必要としない市民向けの入口。

// ⛰ 標高の断面図（2026-09-22）。国土地理院の標高タイル（DEM1A → DEM5A → DEM5B → DEM10B の順に値のあるもの）を
// ブラウザで読み、線に沿って標高を取る。サーバー（CiDAO）は使わない。
// 標高タイルは地面の高さで、アンダーパスの路面が正しく入っていないこともある。冠水する高さを示すものではない
// 1m（航空レーザー）が最優先。地理院地図の断面図・標高APIと同じ並びで、アンダーパスのような細い窪みは1mでないと出ない
// （北柏付近で 5m=4.74m に対し 1m=1.36m／地理院の標高API 1.4m を確認）
const DEM_SOURCES = [
  { url: "https://cyberjapandata.gsi.go.jp/xyz/dem1a_png/{z}/{x}/{y}.png", z: 17, label: "1mメッシュ（航空レーザー）" },
  { url: "https://cyberjapandata.gsi.go.jp/xyz/dem5a_png/{z}/{x}/{y}.png", z: 15, label: "5mメッシュ（航空レーザー）" },
  { url: "https://cyberjapandata.gsi.go.jp/xyz/dem5b_png/{z}/{x}/{y}.png", z: 15, label: "5mメッシュ（写真測量）" },
  { url: "https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png", z: 14, label: "10mメッシュ" }
];
const demTileCache = new Map();
const profileLayer = L.layerGroup();

function demTile(source, x, y) {
  const key = `${source.z}/${source.url}/${x}/${y}`;
  if (!demTileCache.has(key)) {
    demTileCache.set(key, new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 256; canvas.height = 256;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          resolve(ctx.getImageData(0, 0, 256, 256).data);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null); // 海や測量のない場所はタイル自体が無い（404）
      img.src = source.url.replace("{z}", source.z).replace("{x}", x).replace("{y}", y);
    }));
  }
  return demTileCache.get(key);
}

// 標高PNGの値：R*65536 + G*256 + B。2^23 は「値なし」、2^23 を超えると負の値（0.01m単位）
async function elevationAt(lat, lon) {
  for (const source of DEM_SOURCES) {
    const n = 2 ** source.z;
    const fx = (lon + 180) / 360 * n * 256;
    const rad = lat * Math.PI / 180;
    const fy = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n * 256;
    const data = await demTile(source, Math.floor(fx / 256), Math.floor(fy / 256));
    if (!data) continue;
    const i = ((Math.floor(fy) % 256) * 256 + (Math.floor(fx) % 256)) * 4;
    const v = data[i] * 65536 + data[i + 1] * 256 + data[i + 2];
    if (v === 8388608) continue;
    return { h: (v < 8388608 ? v : v - 16777216) * 0.01, source: source.label };
  }
  return { h: null, source: "" };
}

// 線に沿って等間隔に点を取る（最短2m・最大1500点。1mのデータの細い窪みを見落とさないため）
function samplePath(path) {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + passedRoadDistanceM(path[i - 1], path[i]));
  const total = cum[cum.length - 1];
  const step = Math.max(2, total / 1500);
  const count = Math.max(1, Math.ceil(total / step));
  const out = [];
  let j = 0;
  for (let k = 0; k <= count; k++) {
    const d = Math.min(total, k * step);
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j];
    const r = seg ? (d - cum[j]) / seg : 0;
    const a = path[j], b = path[j + 1];
    out.push({ lat: a[0] + (b[0] - a[0]) * r, lon: a[1] + (b[1] - a[1]) * r, d });
  }
  return out;
}

function closeElevationProfile() {
  document.getElementById("profile-panel")?.setAttribute("hidden", "");
  profileLayer.clearLayers();
  map.removeLayer(profileLayer);
}

async function showElevationProfile(path, title) {
  if (!Array.isArray(path) || path.length < 2) return;
  const panel = document.getElementById("profile-panel");
  const body = document.getElementById("profile-body");
  if (!panel || !body) return;
  map.closePopup();
  panel.hidden = false;
  document.getElementById("profile-title").textContent = `⛰ 標高の断面図：${title}`;
  body.innerHTML = `<p class="profile-note">標高を読み込み中…</p>`;
  profileLayer.clearLayers();
  profileLayer.addTo(map);
  L.polyline(path, { color: "#6d4c41", weight: 4, opacity: .8, dashArray: "6 5", interactive: false }).addTo(profileLayer);

  const samples = samplePath(path);
  const values = await Promise.all(samples.map(s => elevationAt(s.lat, s.lon)));
  samples.forEach((s, i) => { s.h = values[i].h; s.source = values[i].source; });
  const valid = samples.filter(s => s.h !== null);
  if (!valid.length) { body.innerHTML = `<p class="profile-note">この区間の標高データがありません（海の上など）。</p>`; return; }

  const total = samples[samples.length - 1].d;
  const min = valid.reduce((a, b) => (b.h < a.h ? b : a));
  const max = valid.reduce((a, b) => (b.h > a.h ? b : a));
  const lo = Math.floor(min.h - 1), hi = Math.ceil(max.h + 1);
  const W = 640, H = 220, L0 = 44, R0 = 12, T0 = 12, B0 = 28;
  const px = d => L0 + (total ? d / total : 0) * (W - L0 - R0);
  const py = h => T0 + (hi - h) / (hi - lo || 1) * (H - T0 - B0);
  let dLine = "", pen = false;
  samples.forEach(s => {
    if (s.h === null) { pen = false; return; }
    dLine += `${pen ? "L" : "M"}${px(s.d).toFixed(1)},${py(s.h).toFixed(1)} `;
    pen = true;
  });
  const area = `M${px(valid[0].d).toFixed(1)},${H - B0} ` + valid.map(s => `L${px(s.d).toFixed(1)},${py(s.h).toFixed(1)}`).join(" ") + ` L${px(valid[valid.length - 1].d).toFixed(1)},${H - B0} Z`;
  const km = d => (d >= 1000 ? `${(d / 1000).toFixed(2)}km` : `${Math.round(d)}m`);
  const sources = Array.from(new Set(valid.map(s => s.source))).join("・");
  body.innerHTML = `
    <svg class="profile-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="標高の断面図">
      <rect x="${L0}" y="${T0}" width="${W - L0 - R0}" height="${H - T0 - B0}" fill="#f7f9fc" stroke="#d5dde6"/>
      <path d="${area}" fill="rgba(109,76,65,.14)"/>
      <path d="${dLine}" fill="none" stroke="#6d4c41" stroke-width="2.2"/>
      <text x="${L0 - 6}" y="${py(hi) + 4}" text-anchor="end" font-size="11" fill="#5a6675">${hi}m</text>
      <text x="${L0 - 6}" y="${py(lo) + 4}" text-anchor="end" font-size="11" fill="#5a6675">${lo}m</text>
      <text x="${L0}" y="${H - 8}" font-size="11" fill="#5a6675">始</text>
      <text x="${W - R0}" y="${H - 8}" text-anchor="end" font-size="11" fill="#5a6675">終 ${km(total)}</text>
      <circle cx="${px(min.d)}" cy="${py(min.h)}" r="5" fill="#b8322c"/>
      <text x="${Math.min(W - R0 - 4, Math.max(L0 + 4, px(min.d)))}" y="${Math.min(H - B0 - 6, py(min.h) + 18)}" text-anchor="middle" font-size="12" font-weight="700" fill="#b8322c">最低 ${min.h.toFixed(2)}m</text>
      <line id="profile-cursor" x1="0" x2="0" y1="${T0}" y2="${H - B0}" stroke="#16324f" stroke-width="1" visibility="hidden"/>
    </svg>
    <p class="profile-readout" id="profile-readout">最低 <b>${min.h.toFixed(2)}m</b>（始点から${km(min.d)}）・最高 ${max.h.toFixed(2)}m・高低差 ${(max.h - min.h).toFixed(2)}m　<span>グラフをなぞると、その地点の標高が出ます</span></p>
    <p class="profile-note">周りより低い場所を見つける参考です。<strong>冠水する高さを示すものではありません。</strong>標高は地面の高さで、アンダーパスの路面などは正しく入っていないことがあります。出典：国土地理院 標高タイル（${escapeHtml(sources)}）。始＝なぞり始めた側。</p>`;

  const minMark = L.circleMarker([min.lat, min.lon], { radius: 7, color: "#fff", weight: 2, fillColor: "#b8322c", fillOpacity: 1, interactive: false }).addTo(profileLayer);
  minMark.bindTooltip(`最低 ${min.h.toFixed(2)}m`, { permanent: true, direction: "top", offset: [0, -6] });
  const cursorMark = L.circleMarker([samples[0].lat, samples[0].lon], { radius: 6, color: "#fff", weight: 2, fillColor: "#16324f", fillOpacity: 1, interactive: false });
  const svg = body.querySelector(".profile-svg");
  const readout = document.getElementById("profile-readout");
  const baseReadout = readout.innerHTML;
  const onMove = event => {
    const rect = svg.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * W;
    const d = Math.max(0, Math.min(total, (x - L0) / (W - L0 - R0) * total));
    const s = samples.reduce((a, b) => (Math.abs(b.d - d) < Math.abs(a.d - d) ? b : a));
    const cursor = svg.querySelector("#profile-cursor");
    cursor.setAttribute("x1", px(s.d)); cursor.setAttribute("x2", px(s.d)); cursor.setAttribute("visibility", "visible");
    cursorMark.setLatLng([s.lat, s.lon]).addTo(profileLayer);
    readout.innerHTML = `始点から${km(s.d)}：<b>${s.h === null ? "データなし" : `${s.h.toFixed(2)}m`}</b>（最低 ${min.h.toFixed(2)}m）`;
  };
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerdown", onMove);
  svg.addEventListener("pointerleave", () => { readout.innerHTML = baseReadout; svg.querySelector("#profile-cursor").setAttribute("visibility", "hidden"); profileLayer.removeLayer(cursorMark); });
}

document.addEventListener("click", event => {
  if (event.target.closest?.("#profile-close")) { closeElevationProfile(); return; }
  const button = event.target.closest?.("[data-profile]");
  if (!button) return;
  const [type, id] = button.dataset.profile.split(":");
  const road = type === "kansui"
    ? kansuiData.find(r => String(r.id) === id)
    : passedRoadsData.find(r => String(r.id) === id);
  if (!road) return;
  const label = type === "kansui" ? "冠水した道路（みんつくへの投稿）" : road.kind === "blocked" ? "通れない道" : "通れた道";
  showElevationProfile(road.path, label);
});

function profileButtonHtml(type, road) {
  return road?.path?.length > 1 && road.id != null
    ? `<br><button type="button" class="profile-btn" data-profile="${type}:${escapeAttribute(String(road.id))}">⛰ この道の断面図（標高）</button>`
    : "";
}

const citizenRoadDraft = { active: false, kind: "blocked", points: [], busy: false, retryAt: 0, timer: null, doubleClickZoom: true };
const citizenRoadDraftLayer = L.layerGroup();

function citizenRoadMessage(text, error = false, html = false) {
  const node = document.getElementById("citizen-road-status");
  // html=true を渡すのは、この中で組み立てた文だけ（利用者の入力は入れない）
  if (html) node.innerHTML = text; else node.textContent = text;
  node.classList.toggle("is-error", error);
}

function updateCitizenRoadControls() {
  const draft = citizenRoadDraft;
  const remaining = Math.max(0, Math.ceil((draft.retryAt - Date.now()) / 1000));
  document.getElementById("citizen-road-count").textContent = `${draft.points.length}点・約${Math.round(passedRoadPathLengthM(draft.points))}m`;
  document.getElementById("citizen-road-back").disabled = draft.busy || !draft.points.length || Boolean(draft.editPoint);   // 地点の位置直しでは唯一の点を消させない
  document.getElementById("citizen-road-cancel").disabled = draft.busy;
  const finish = document.getElementById("citizen-road-finish");
  finish.disabled = draft.busy || draft.points.length < (draft.editPoint ? 1 : 2) || remaining > 0;
  finish.textContent = draft.kind === "profile" ? "完了（断面図を見る）" : draft.busy ? (draft.editId ? "保存中…" : "送信中…") : remaining ? `あと${remaining}秒` : draft.editOwner ? "完了（直した内容を保存）" : draft.editId ? (draft.editPoint ? "完了（位置を保存・運営）" : "完了（線を保存・運営）") : `完了（${draft.kind === "blocked" ? "赤" : "青"}く塗る）`;
  document.querySelectorAll("#citizen-road-editor input, #citizen-road-editor select").forEach(node => { node.disabled = draft.busy; });
}

// なぞった点は指（マウス）で動かせる。点と点の間の「＋」を動かす／押すと、そこに経過点が入る（2026-09-25 事業主指示）。
// ドラッグ中は線だけ追従させ、離したときに全体を描き直す（ハンドルを作り直すとドラッグが切れるため）。
let citizenRoadHandleTouchedAt = 0;   // ハンドルを触った直後の地図クリックで点を足さないため
function citizenRoadHandleIcon(kind, label, isMid, isCut = false) {
  const color = isCut ? "#e65100" : kind === "blocked" ? KANSUI_COLOR : kind === "profile" ? "#6d4c41" : "#1565c0";
  return L.divIcon({
    className: `citizen-road-point citizen-road-handle${isMid ? " is-mid" : ""}${isCut ? " is-cut" : ""}`,
    html: `<span style="${isMid ? `border-color:${color};color:${color}` : `background:${color}`}">${label}</span>`,
    iconSize: isMid ? [22, 22] : [28, 28], iconAnchor: isMid ? [11, 11] : [14, 14]
  });
}

// 線の途中で飛んでいる区間（この距離を超える直線）。運営の線直しで「✂」を出す判定と、開いたときの案内に使う
const CITIZEN_ROAD_GAP_M = 1000;
function citizenRoadGaps(points) {
  const gaps = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const m = passedRoadDistanceM(points[i], points[i + 1]);
    if (m > CITIZEN_ROAD_GAP_M) gaps.push({ index: i, meters: m });
  }
  return gaps;
}

// 運営：線を splitAt 番目の点の手前で2本に切る（前半は元の記録を更新、後半は同じ時刻・メモの新しい記録）。
// サーバー側は cidao passed-roads/route.ts の PATCH ?splitAt=（2026-09-26）
async function splitCitizenRoad(splitAt, gapM) {
  const draft = citizenRoadDraft;
  if (!draft.active || draft.busy || !draft.editId) return;
  if (splitAt < 2 || splitAt > draft.points.length - 2) { citizenRoadMessage("前後とも2点以上になる場所でしか切れません。", true); return; }
  const km = (gapM / 1000).toFixed(1);
  if (!window.confirm(`${splitAt}番と${splitAt + 1}番の間（約${km}km 飛んでいる区間）で線を2本に切ります。\n前半はこの記録のまま、後半は同じ時刻・メモを引き継いだ別の記録として保存します。よろしいですか？`)) return;
  const id = draft.editId;
  const path = draft.points.map(point => [Number(point[0]), Number(point[1])]);
  const endpoint = moderationEndpoint();
  let key = moderationKey();
  draft.busy = true;
  updateCitizenRoadControls();
  citizenRoadMessage("線を切っています…");
  const send = k => fetch(`${endpoint}?id=${encodeURIComponent(id)}&splitAt=${splitAt}`, {
    method: "PATCH", headers: { "Content-Type": "application/json", "x-moderation-key": k }, body: JSON.stringify({ path })
  });
  try {
    let response = await send(key);
    if (response.status === 403) {
      try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
      key = askModerationKey();
      if (!key) throw new Error("合言葉が違います");
      response = await send(key);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    const first = path.slice(0, splitAt), second = path.slice(splitAt);
    // 配信側の短いキャッシュを待たず、画面の記録をその場で書き換える（前半＝元の記録、後半＝新しい記録）
    const road = passedRoadsData.find(r => String(r.id) === id);
    if (road) {
      road.path = first;
      road.pointCount = Number(result.pointCount) || first.length;
      road.lengthM = Number(result.lengthM) || passedRoadPathLengthM(first);
      if (result.second && result.second.id) {
        passedRoadsData.unshift({
          ...road, id: String(result.second.id), path: second, imageUrls: [],
          pointCount: Number(result.second.pointCount) || second.length,
          lengthM: Number(result.second.lengthM) || passedRoadPathLengthM(second),
          createdAt: result.second.createdAt || new Date().toISOString()
        });
      }
      renderPassedRoadsLayer();
      renderPassedRoadsList();
    }
    draft.busy = false;
    draft.points = first;
    drawCitizenRoadPreview();
    const rest = citizenRoadGaps(first).length;
    citizenRoadMessage(`切りました。前半（${first.length}点）はこの画面で続けて直せます。後半（${second.length}点）は別の記録として保存しました（線を押すと直せます）。`
      + (rest ? `　⚠ 前半にまだ${rest}か所、1km超の区間があります。` : ""));
  } catch (error) {
    draft.busy = false;
    updateCitizenRoadControls();
    drawCitizenRoadPreview();
    citizenRoadMessage(`切れませんでした（${error?.message || "接続エラー"}）。線は残っています。`, true);
  }
}
function drawCitizenRoadPreview() {
  citizenRoadDraftLayer.clearLayers();
  const { points, kind } = citizenRoadDraft;
  const color = kind === "blocked" ? KANSUI_COLOR : kind === "profile" ? "#6d4c41" : "#1565c0";
  const line = points.length > 1 ? L.polyline(points, { color, weight: 7, opacity: .9, dashArray: "8 6", interactive: false }).addTo(citizenRoadDraftLayer) : null;
  const touched = () => { citizenRoadHandleTouchedAt = Date.now(); };
  const toPoint = latlng => [Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))];
  // 既存の点：動かせる
  points.forEach((point, index) => {
    const marker = L.marker(point, { draggable: !citizenRoadDraft.busy, keyboard: false, icon: citizenRoadHandleIcon(kind, index + 1, false), zIndexOffset: 1000 })
      .addTo(citizenRoadDraftLayer);
    marker.on("mousedown touchstart click dragstart", touched);
    marker.on("drag", event => {
      points[index] = toPoint(event.target.getLatLng());
      if (line) line.setLatLngs(points);
    });
    marker.on("dragend", event => {
      touched();
      // 速いドラッグでは「離した」が「動かした」より先に届き、点が元の位置に戻ることがあった（2026-09-25 事業主報告）。離した位置を必ず取り込む
      points[index] = toPoint(event.target.getLatLng());
      drawCitizenRoadPreview();
      citizenRoadMessage(`${index + 1}番の点を動かしました。線の位置を確認して「完了」を押してください。`);
    });
  });
  // 点と点の間の「＋」：動かす／押すと、そこに経過点が入る
  // 運営の線直しで、1km超（CITIZEN_ROAD_GAP_M）飛んでいる区間は「＋」の代わりに「✂」を出し、そこで線を2本に切れる（2026-09-26）。
  // なぞりで離れた2点をそのまま結んだ直線は、点を動かしても消せないため
  const canSplit = Boolean(citizenRoadDraft.editId) && !citizenRoadDraft.editPoint && !citizenRoadDraft.editOwner;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const gapM = canSplit ? passedRoadDistanceM(a, b) : 0;
    if (gapM > CITIZEN_ROAD_GAP_M) {
      L.polyline([a, b], { color: "#e65100", weight: 4, opacity: .95, dashArray: "2 10", interactive: false }).addTo(citizenRoadDraftLayer);
      const cut = L.marker(mid, { draggable: false, keyboard: false, icon: citizenRoadHandleIcon(kind, "✂", true, true), zIndexOffset: 950 })
        .addTo(citizenRoadDraftLayer);
      cut.bindTooltip(`⚠ ${i + 1}番→${i + 2}番が約${(gapM / 1000).toFixed(1)}km 飛んでいます。押すとここで線を2本に切ります`, { direction: "top", offset: [0, -12] });
      cut.on("mousedown touchstart", touched);
      cut.on("click", event => {
        L.DomEvent.stopPropagation(event);
        touched();
        splitCitizenRoad(i + 1, gapM);
      });
      continue;
    }
    const marker = L.marker(mid, { draggable: !citizenRoadDraft.busy, keyboard: false, icon: citizenRoadHandleIcon(kind, "＋", true), zIndexOffset: 900 })
      .addTo(citizenRoadDraftLayer);
    let insertedAt = -1;
    marker.on("mousedown touchstart", touched);
    marker.on("dragstart", () => {
      touched();
      insertedAt = i + 1;
      points.splice(insertedAt, 0, [...mid]);
    });
    marker.on("drag", event => {
      if (insertedAt < 0) return;
      points[insertedAt] = toPoint(event.target.getLatLng());
      if (line) line.setLatLngs(points);
    });
    marker.on("dragend", () => {
      touched();
      drawCitizenRoadPreview();
      citizenRoadMessage(`${i + 1}番と${i + 3}番の間に経過点を足しました。動かして道に合わせられます。`);
    });
    marker.on("click", event => {
      L.DomEvent.stopPropagation(event);
      touched();
      if (insertedAt >= 0) return; // ドラッグ直後の click は無視
      points.splice(i + 1, 0, [...mid]);
      drawCitizenRoadPreview();
      citizenRoadMessage(`${i + 1}番と${i + 3}番の間に経過点を足しました。動かして道に合わせられます。`);
    });
  }
  updateCitizenRoadControls();
}

// ---- 「いつの状況？」（2026-11-24 事業主決定：畳まずに出す・○時○分ごろを指定できる）----
// 過去の災害の期間と代表の時刻。⚠ 期間は cidao の passed-roads/route.ts の PAST_EVENTS と揃えること。
// 代表の時刻は「その災害でいちばん冠水していた時間帯」で、本人が時刻を入れなかったときだけ使う
const CITIZEN_PAST_EVENTS = {
  "event:typhoon25": { label: "台風25号", at: "2026-09-21T18:00:00+09:00", from: "2026-09-20T00:00:00+09:00", to: "2026-09-24T23:59:00+09:00" },
  "event:aug2026": { label: "8月の豪雨", at: "2026-08-13T12:00:00+09:00", from: "2026-08-13T00:00:00+09:00", to: "2026-08-16T23:59:00+09:00" }
};
const CITIZEN_WHEN_MAX_PAST_MS = 24 * 60 * 60 * 1000;   // API と同じ（いまから24時間より前は、災害の期間内だけ）

// 選んだ「いつ」に合わせて、時刻の入力欄を出す・範囲を決める
function syncCitizenRoadWhen(presetAt) {
  const select = document.getElementById("citizen-road-when");
  const input = document.getElementById("citizen-road-when-at");
  const hint = document.getElementById("citizen-road-when-hint");
  if (!select || !input) return;
  const event = CITIZEN_PAST_EVENTS[select.value] || null;
  const custom = select.value === "custom";
  input.hidden = !(custom || event);
  if (event) {
    input.min = toDateTimeLocal(event.from);
    input.max = toDateTimeLocal(event.to);
    input.value = toDateTimeLocal(presetAt || event.at);
  } else if (custom) {
    input.min = toDateTimeLocal(new Date(Date.now() - CITIZEN_WHEN_MAX_PAST_MS).toISOString());
    input.max = toDateTimeLocal(new Date().toISOString());
    input.value = toDateTimeLocal(presetAt || new Date().toISOString());
  }
  // 説明は「時刻を指定」と災害を選んだときだけ出す（パネルを小さく保つ・2026-11-24）
  if (hint) hint.hidden = !(custom || event);
  if (hint) hint.textContent = event
    ? `${event.label}のときに通った時刻を、分かれば直してください（そのままなら運営が当てた代表の時刻で記録します）。`
    : custom
      ? "通った時刻（24時間以内）を入れてください。この時刻のアメダスの雨量と一緒に記録します。"
      : "この時刻のアメダスの雨量と一緒に記録します。通った時刻に合わせてください。";
}

// 送る時刻を決める。{ endedAt, pastEvent, representative } か { error }
function citizenRoadEndedAt() {
  const value = document.getElementById("citizen-road-when").value;
  const event = CITIZEN_PAST_EVENTS[value] || null;
  if (value !== "custom" && !event) return { endedAt: new Date(Date.now() - Number(value) * 60000).toISOString(), pastEvent: null, representative: false };
  const raw = document.getElementById("citizen-road-when-at").value;
  const at = raw ? new Date(raw) : null;   // datetime-local は端末の時刻（日本時間）として読まれる
  if (!at || Number.isNaN(at.getTime())) return { error: "時刻を入れてください。" };
  if (event) {
    if (at.getTime() < Date.parse(event.from) || at.getTime() > Date.parse(event.to) + 59000) {
      return { error: `${event.label}の期間（${toDateTimeLocal(event.from).replace("T", " ")}〜${toDateTimeLocal(event.to).replace("T", " ")}）の時刻を入れてください。` };
    }
    const representative = toDateTimeLocal(at.toISOString()) === toDateTimeLocal(event.at);
    return { endedAt: at.toISOString(), pastEvent: event, representative };
  }
  if (at.getTime() > Date.now() + 5 * 60000) return { error: "これから先の時刻は入れられません。" };
  if (Date.now() - at.getTime() > CITIZEN_WHEN_MAX_PAST_MS) return { error: "24時間より前の時刻は入れられません（過去の災害は「台風25号のとき」などを選んでください）。" };
  return { endedAt: at.toISOString(), pastEvent: null, representative: false };
}

function startCitizenRoadDrawing(kind) {
  // 道路データを先に読み始める。読めていれば、送るときに道なりへ直せる（待たせない）
  if (kind !== "profile") { try { ensureRoadSnapData(); } catch (error) { /* 読めなくても記録はできる */ } }
  if (citizenRoadDraft.active || blockedPointBusy) return;
  if (passedRoadRecorder.watchId !== null) {
    setPassedRoadRecordStatus("GPSで記録中です。先にGPSの記録を終えてください。", "error");
    return;
  }
  if (roadDrawingMode || locationPickRecordId) {
    setPassedRoadRecordStatus("入力中の場所・区間を確定または取り消してから記録してください。", "error");
    return;
  }
  setQuickRecordOpen(false); // なぞり終えたら結果の文と一緒に開く。取り消したら畳んだまま
  citizenRoadDraft.active = true;
  citizenRoadDraft.kind = kind;
  citizenRoadDraft.points = [];
  citizenRoadDraft.retryAt = 0;
  citizenRoadDraft.doubleClickZoom = map.doubleClickZoom.enabled();
  map.doubleClickZoom.disable();
  map.closePopup();
  showGeoDeniedGuide(false);
  showMintsukuHint(false);
  closeElevationProfile();
  document.getElementById("citizen-road-title").textContent = kind === "blocked" ? "🚫 通れない道を赤く塗る" : kind === "profile" ? "⛰ 断面図を作る道をなぞる（記録はしません）" : "🔵 通れた道を青く塗る";
  document.getElementById("citizen-road-editor").hidden = false;
  document.getElementById("citizen-road-editor").dataset.kind = kind;
  document.getElementById("citizen-road-when").value = "0";
  syncCitizenRoadWhen();
  document.getElementById("citizen-road-note").value = "";
  document.getElementById("citizen-road-options").open = false;
  document.getElementById("map-pane").classList.add("is-citizen-drawing");
  document.body.classList.add("citizen-road-editing");
  map.invalidateSize({ pan: false });
  citizenRoadDraftLayer.addTo(map);
  citizenRoadMessage("道の始まりをタップ → 曲がり角 → 終わりの順にタップしてください。");
  drawCitizenRoadPreview();
  document.getElementById("citizen-road-cancel").focus({ preventScroll: true });
  scheduleMapResize();
  // ⚠ 拡大は画面の作り直し（全画面化・invalidateSize）より後に、アニメーション無しで行う。
  // 先に setZoom すると、直後のサイズ変更で元のズームへ戻り、タップしても点が入らない
  // （2026-09-24 中司さんの「浸水領域の道が追加できない」。広域のまま押すと無反応に見えていた）
  setTimeout(() => {
    if (citizenRoadDraft.active && map.getZoom() < MAP_RECORD_MIN_ZOOM) map.setZoom(16, { animate: false });
  }, 300);
}

async function addCitizenRoadPoint(latlng) {
  const draft = citizenRoadDraft;
  if (!draft.active || draft.busy) return;
  if (draft.editPoint) { citizenRoadMessage("地点の記録は点を1つだけ持ちます。青い点を指で動かしてください。", true); return; }
  if (map.getZoom() < MAP_RECORD_MIN_ZOOM) {
    // 断るだけでは行き止まりになるので、タップした場所を拡大して続けられるようにする（2026-09-24）
    map.setView(latlng, 16, { animate: false });
    citizenRoadMessage("道路が見分けられる大きさまで拡大しました。もう一度、道をタップしてください。", true);
    return;
  }
  if (draft.points.length >= 2000) { citizenRoadMessage("点が多すぎます。ここまでを完了してください。", true); return; }
  const point = [Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))];
  const last = draft.points[draft.points.length - 1];
  if (last && passedRoadDistanceM(last, point) < 1) return;
  // 前の点から 1km（CITIZEN_ROAD_GAP_M）超のタップは、そのままつなぐと飛んだ直線になる（2026-09-26・案B）。
  // 点が1つだけなら置き直し、2つ以上なら「ここまでを送って新しい線を始める」か「この点は足さない」かを聞く
  if (last && passedRoadDistanceM(last, point) > CITIZEN_ROAD_GAP_M) {
    const km = (passedRoadDistanceM(last, point) / 1000).toFixed(1);
    if (draft.editId) { citizenRoadMessage(`前の点から約${km}km離れているため足しませんでした。別の道は「完了」で保存してから、新しく記録してください。`, true); return; }
    if (draft.kind === "profile") { citizenRoadMessage(`前の点から約${km}km離れているため足しませんでした。断面図は1本の道でなぞってください。`, true); return; }
    if (draft.points.length < 2) {
      draft.points = [point];
      drawCitizenRoadPreview();
      citizenRoadMessage(`前の点から約${km}km離れていたので、最初の点を置き直しました。次に、道の終わりか曲がり角をタップしてください。`);
      return;
    }
    if (!window.confirm(`前の点から約${km}km離れています。そのままつなぐと、道ではない場所に直線が引かれます。\n\nOK＝ここまでの線を送り、この点から新しい線を始める\nキャンセル＝この点は足さない`)) {
      citizenRoadMessage(`前の点から約${km}km離れているため足しませんでした。`, true);
      return;
    }
    const kind = draft.kind;
    const when = document.getElementById("citizen-road-when").value;
    const whenAt = document.getElementById("citizen-road-when-at").value;
    const note = document.getElementById("citizen-road-note").value;
    await finishCitizenRoadDrawing();
    if (citizenRoadDraft.active) return;   // 送れなかった（線と案内はそのまま残っている）
    startCitizenRoadDrawing(kind);
    if (!citizenRoadDraft.active) return;
    document.getElementById("citizen-road-when").value = when;
    syncCitizenRoadWhen(whenAt ? new Date(whenAt).toISOString() : undefined);
    document.getElementById("citizen-road-note").value = note;
    citizenRoadDraft.points.push(point);
    drawCitizenRoadPreview();
    citizenRoadMessage("前の線は送りました。ここから新しい線です。次に、道の終わりか曲がり角をタップしてください。");
    return;
  }
  if (passedRoadPathLengthM([...draft.points, point]) > 30000) {
    citizenRoadMessage("1回に記録できるのは30kmまでです。ここまでを完了してください。", true);
    return;
  }
  draft.points.push(point);
  drawCitizenRoadPreview();
  citizenRoadMessage(draft.points.length < 2 ? "次に、道の終わりか曲がり角をタップしてください。" : "曲がり角を追加できます。点は指で動かせ、点の間の「＋」で経過点を足せます。線の位置を確認して「完了」を押してください。");
}

function closeCitizenRoadDrawing() {
  if (citizenRoadDraft.busy) return;
  // 直していた元の線を地図に戻す（保存したときは、呼び出し側がこのあと新しい線で描き直す）
  const restoreHidden = passedRoadHiddenWhileEditing !== null;
  passedRoadHiddenWhileEditing = null;
  if (restoreHidden) renderPassedRoadsLayer();
  citizenRoadDraft.active = false;
  citizenRoadDraft.points = [];
  citizenRoadDraft.editId = null;
  citizenRoadDraft.editPoint = false;
  citizenRoadDraft.editOwner = false;
  const options = document.getElementById("citizen-road-options");
  if (options) options.hidden = false;
  const whenBox = document.getElementById("citizen-road-when-box");
  if (whenBox) whenBox.hidden = false;
  delete document.getElementById("citizen-road-editor").dataset.edit;
  ["citizen-road-photo", "citizen-road-source"].forEach(id => { const label = document.getElementById(id)?.closest("label"); if (label) label.hidden = false; });
  document.querySelector("#citizen-road-editor .citizen-photo-warn")?.removeAttribute("hidden");
  clearInterval(citizenRoadDraft.timer);
  citizenRoadDraft.timer = null;
  citizenRoadDraftLayer.clearLayers();
  map.removeLayer(citizenRoadDraftLayer);
  if (citizenRoadDraft.doubleClickZoom) map.doubleClickZoom.enable();
  document.getElementById("citizen-road-editor").hidden = true;
  document.getElementById("map-pane").classList.remove("is-citizen-drawing");
  document.body.classList.remove("citizen-road-editing");
  scheduleMapResize();
  document.getElementById("quick-record-toggle")?.focus({ preventScroll: true });
}

async function finishCitizenRoadDrawing() {
  const draft = citizenRoadDraft;
  if (!draft.active || draft.busy || draft.points.length < (draft.editPoint ? 1 : 2) || draft.retryAt > Date.now()) return;
  if (draft.kind === "profile") {
    // 断面図は記録を送らない。線を残して断面図を開く
    const path = draft.points.map(point => [...point]);
    closeCitizenRoadDrawing();
    showElevationProfile(path, "なぞった道");
    return;
  }
  if (draft.editId && draft.editOwner) {
    // 本人の直し（2026-11-24）：線・時刻・メモを PATCH。合言葉の代わりに端末IDを送り、サーバーが同じ端末・24時間以内かを確かめる。
    // 時刻を変えるとサーバーがその時刻のアメダスの雨量を取り直す
    const when = citizenRoadEndedAt();
    if (when.error) { citizenRoadMessage(when.error, true); document.getElementById("citizen-road-when-at")?.focus(); return; }
    const id = draft.editId;
    const road = passedRoadsData.find(r => String(r.id) === id);
    const path = draft.points.map(point => [Number(point[0]), Number(point[1])]);
    const note = document.getElementById("citizen-road-note").value.replace(/\s+/g, " ").trim().slice(0, 200);
    const body = { deviceId: passedRoadDeviceId(), path, note };
    const timeChanged = !road || toDateTimeLocal(road.endedAt) !== toDateTimeLocal(when.endedAt);
    if (timeChanged) body.endedAt = when.endedAt;
    draft.busy = true;
    updateCitizenRoadControls();
    citizenRoadMessage(timeChanged ? "保存しています…（新しい時刻の雨量を取り直しています）" : "保存しています…");
    try {
      const endpoint = String(APP_CONFIG.passedRoadsEndpoint || "").trim();
      const response = await fetch(`${endpoint}?id=${encodeURIComponent(id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const reasons = {
          too_late: "送信から24時間を過ぎたため直せません（直したいときは「💬 要望を送る」で運営へ）",
          not_found: "この端末から送った記録ではないため直せません",
          hidden: "取り消した記録は直せません",
          stale_time: "24時間より前の時刻は入れられません（過去の災害は「台風25号のとき」などを選んでください）",
          future_time: "これから先の時刻は入れられません",
          outside_inzai: "印西市の外だけの線は保存できません",
          too_long: "線が長すぎます（30kmまで）"
        };
        throw new Error(reasons[result.error] || result.error || `HTTP ${response.status}`);
      }
      draft.busy = false;
      closeCitizenRoadDrawing();
      // 配信側の短いキャッシュで古い内容が返ることがあるので、保存した内容をその場で画面に入れてから描き直す
      if (road) {
        road.path = path;
        road.pointCount = Number(result.pointCount) || path.length;
        road.lengthM = Number(result.lengthM) || passedRoadPathLengthM(path);
        road.note = note;
        if (result.endedAt) road.endedAt = result.endedAt;
        if (result.rain) road.rain = { ...(road.rain || {}), ...result.rain };
        renderPassedRoadsLayer();
        renderPassedRoadsList();
      }
      focusPassedRoad(id);
      setPassedRoadRecordStatus(timeChanged ? "直しました。雨量は新しい時刻で取り直しています。" : "直しました。", "");
    } catch (error) {
      draft.busy = false;
      citizenRoadMessage(`保存できませんでした（${error?.message || "接続エラー"}）。線と入力はそのままです。`, true);
      updateCitizenRoadControls();
    }
    return;
  }
  if (draft.editId) {
    // 運営の線の直し：道なりに寄せてから PATCH で path だけ送る（時刻・メモ・雨量は変えない）
    const id = draft.editId;
    draft.busy = true;
    updateCitizenRoadControls();
    citizenRoadMessage("保存しています…");
    // 運営が置いた位置をそのまま送る。道なりの補正（snapPathToRoads）は、動かした点を元の道路へ戻してしまい「反映されない」ように見えたので掛けない（2026-09-25）
    const path = draft.points.map(point => [Number(point[0]), Number(point[1])]);
    const endpoint = moderationEndpoint();
    let key = moderationKey();
    const send = k => fetch(`${endpoint}?id=${encodeURIComponent(id)}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", "x-moderation-key": k }, body: JSON.stringify({ path })
    });
    try {
      let response = await send(key);
      if (response.status === 403) {
        try { localStorage.removeItem(MODERATION_KEY_STORAGE); } catch {}
        key = askModerationKey();
        if (!key) throw new Error("合言葉が違います");
        response = await send(key);
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      draft.busy = false;
      closeCitizenRoadDrawing();
      // 配信側の短いキャッシュで古い線が返ることがあるので、保存した線をその場で画面に入れてから描き直す
      const road = passedRoadsData.find(r => String(r.id) === id);
      if (road) {
        road.path = path;
        road.pointCount = Number(result.pointCount) || path.length;
        road.lengthM = Number(result.lengthM) || passedRoadPathLengthM(path);
        renderPassedRoadsLayer();
        renderPassedRoadsList();
      }
      focusPassedRoad(id);
      setPassedRoadRecordStatus("線を保存しました（運営）。", "");
    } catch (error) {
      draft.busy = false;
      citizenRoadMessage(`保存できませんでした（${error?.message || "接続エラー"}）。線は残っています。`, true);
      updateCitizenRoadControls();
    }
    return;
  }
  // 過去の災害を選んだときは、その災害の代表の時刻で送る（2026-09-25）。
  // 台風25号の冠水を集め直すため、API 側も PAST_EVENTS の期間だけ後から受けるようにした。
  // ⚠ 期間と代表の時刻は cidao の passed-roads/route.ts の PAST_EVENTS と揃えること。
  // 代表の時刻は「その災害でいちばん冠水していた時間帯」で、本人の申告ではない。メモにその旨を残す。
  // 2026-11-24：本人が時刻を入れられるようにした（citizenRoadEndedAt）。代表の時刻のままのときだけ、メモに「代表値」と残す
  const when = citizenRoadEndedAt();
  if (when.error) { citizenRoadMessage(when.error, true); document.getElementById("citizen-road-when-at")?.focus(); return; }
  const pastEvent = when.pastEvent;
  const endedAt = when.endedAt;
  draft.busy = true;
  updateCitizenRoadControls();
  citizenRoadMessage("道路に合わせています…");
  // なぞった線を道なりに直してから送る（直せなければ元のまま送る。2026-09-24）
  const snapped = await snapPathToRoads(draft.points.map(point => [...point]));
  citizenRoadMessage("送信しています…");
  const result = await submitPassedRoadRecord({
    kind: draft.kind, source: "map", path: snapped,
    startedAt: endedAt, endedAt,
    // もとになったSNSの投稿URL（任意・1つ）。AIの自動読み取りが取りこぼした投稿を手で足せるように（2026-09-25）
    sourceUrls: (() => {
      const raw = String(document.getElementById("citizen-road-source")?.value || "").trim();
      return /^https?:\/\//i.test(raw) ? [raw] : [];
    })(),
    note: (pastEvent ? (when.representative ? `［${pastEvent.label}のとき・時刻は運営が当てた代表値］ ` : `［${pastEvent.label}のとき］ `) : "")
      + document.getElementById("citizen-road-note").value.trim().slice(0, 160)
  });
  draft.busy = false;
  if (result.ok) {
    const kind = draft.kind;
    closeCitizenRoadDrawing();
    // 過去の災害の記録は、県全体を集めているみんつくにも残してもらう（2026-09-25 C案）
    setPassedRoadRecordStatus(
      `記録しました。${kind === "blocked" ? "赤" : "青"}い線で表示しています。間違えた場合は下の「取り消す」で戻せます。`
      + (pastEvent ? `　この${pastEvent.label}の記録は「過去の実績」で見られます。` : ""), "");
    const src = document.getElementById("citizen-road-source"); if (src) src.value = "";
    const photoNote = await attachCitizenPhoto(result.payload && result.payload.id);
    if (photoNote) setPassedRoadRecordStatus(`記録しました。${photoNote}間違えた場合は下の「取り消す」で戻せます。`, "");
    // 写真は記録のあとに付くので、線を読み直してポップアップに写真が出るようにする
    if (photoNote === "写真も付けました。") await ensurePassedRoadsLayer(true);
    const mintsuku = document.getElementById("passed-road-mintsuku");
    if (mintsuku && pastEvent && kind === "blocked") mintsuku.hidden = false;
    document.getElementById("map-pane").scrollIntoView({ block: "center" });
    return;
  }
  citizenRoadMessage(`送れませんでした。${result.error} 線は残っています。`, true);
  if (result.retryAfterSeconds) {
    draft.retryAt = Date.now() + result.retryAfterSeconds * 1000;
    clearInterval(draft.timer);
    draft.timer = setInterval(() => {
      updateCitizenRoadControls();
      if (draft.retryAt <= Date.now()) {
        clearInterval(draft.timer);
        draft.timer = null;
        citizenRoadMessage("もう一度「完了」を押して送れます。線とメモはそのままです。");
      }
    }, 1000);
  }
  updateCitizenRoadControls();
}

function openMapRecordPopup(latlng) {
  if (passedRoadRecorder.watchId !== null) {
    setPassedRoadRecordStatus("「通れた道」を記録中です。先に停止（送信）してください。", "error");
    return;
  }
  if (map.getZoom() < MAP_RECORD_MIN_ZOOM) {
    setPassedRoadRecordStatus(`地図をもう少し拡大してから長押ししてください（道路が見分けられる大きさ・ズーム${MAP_RECORD_MIN_ZOOM}以上）。`, "error");
    return;
  }
  const html = `
    <div class="map-record-popup">
      <div class="mrp-title">この場所を後から記録する</div>
      <div class="mrp-row"><label>いつ：<select class="mrp-when">
        <option value="0">いま</option><option value="30">30分前</option><option value="60">1時間前</option><option value="120">2時間前</option><option value="180">3時間前</option><option value="custom">時刻を指定</option>
      </select></label><input type="datetime-local" class="mrp-custom" hidden></div>
      <input type="text" class="mrp-note-input" maxlength="200" placeholder="一言メモ（任意）">
      <div class="mrp-row"><button type="button" class="mrp-btn is-blocked">🚫 通れなかった</button><button type="button" class="mrp-btn is-passed">🔵 通れた</button></div>
      <p class="mrp-note">記録した本人の申告として地図に載ります（匿名）。</p>
      <p class="mrp-status"></p>
    </div>`;
  mapRecordPopup = L.popup({ maxWidth: 280, closeButton: true }).setLatLng(latlng).setContent(html).openOn(map);
  const root = mapRecordPopup.getElement();
  if (!root) return;
  const when = root.querySelector(".mrp-when");
  const custom = root.querySelector(".mrp-custom");
  const status = root.querySelector(".mrp-status");
  when.addEventListener("change", () => {
    custom.hidden = when.value !== "custom";
    if (!custom.hidden && !custom.value) custom.value = toDateTimeLocal(new Date().toISOString());
  });
  const endedAtFromForm = () => {
    if (when.value === "custom") {
      const at = new Date(custom.value);
      return Number.isNaN(at.getTime()) ? null : at;
    }
    return new Date(Date.now() - Number(when.value) * 60000);
  };
  root.querySelectorAll(".mrp-btn").forEach(button => {
    button.addEventListener("click", async () => {
      const kind = button.classList.contains("is-blocked") ? "blocked" : "passed";
      const endedAt = endedAtFromForm();
      if (!endedAt) { status.textContent = "時刻を入れてください。"; status.classList.add("is-error"); return; }
      if (Math.abs(Date.now() - endedAt.getTime()) > 24 * 3600000) { status.textContent = "24時間より前・先の時刻は記録できません。"; status.classList.add("is-error"); return; }
      root.querySelectorAll(".mrp-btn").forEach(b => { b.disabled = true; });
      status.classList.remove("is-error");
      status.textContent = "送信中…";
      const result = await submitPassedRoadRecord({
        kind, source: "map", path: [[latlng.lat, latlng.lng]],
        startedAt: endedAt.toISOString(), endedAt: endedAt.toISOString(),
        note: root.querySelector(".mrp-note-input").value.trim().slice(0, 200)
      });
      if (result.ok) {
        map.closePopup(mapRecordPopup);
        setPassedRoadRecordStatus(`記録しました（${kind === "blocked" ? "🚫 通れなかった" : "🔵 通れた"}・${formatDateTime(toDateTimeLocal(endedAt.toISOString()))}）。`, "");
        showMintsukuHint(kind === "blocked");
      } else {
        status.textContent = `送れませんでした（${result.error}）`;
        status.classList.add("is-error");
        root.querySelectorAll(".mrp-btn").forEach(b => { b.disabled = false; });
      }
    });
  });
}

// ↩ 自分の記録の取り消し。誤タップやテスト送信で自宅の位置が公開されたままにならないよう、
// 送信から10分以内・同じ端末からだけ非表示にできる（サーバー側 DELETE が端末IDと時間を確認する）。
const PASSED_ROADS_OWN_KEY = "cbi-disaster-passed-roads-own-v1";
const UNDO_WINDOW_MS = 10 * 60 * 1000;

function ownPassedRoads() {
  try {
    const list = JSON.parse(localStorage.getItem(PASSED_ROADS_OWN_KEY) || "[]");
    const fresh = Array.isArray(list) ? list.filter(x => x && Date.now() - new Date(x.createdAt).getTime() < UNDO_WINDOW_MS) : [];
    localStorage.setItem(PASSED_ROADS_OWN_KEY, JSON.stringify(fresh));
    return fresh;
  } catch { return []; }
}

function rememberOwnPassedRoad(id, createdAt) {
  const list = ownPassedRoads().filter(x => x.id !== id);
  list.push({ id, createdAt });
  localStorage.setItem(PASSED_ROADS_OWN_KEY, JSON.stringify(list));
  try {
    const mine = ownEditablePassedRoads().filter(x => x.id !== id);
    mine.push({ id, createdAt });
    localStorage.setItem(PASSED_ROADS_MINE_KEY, JSON.stringify(mine));
  } catch {}
}

// ✏ 自分の記録を直す（2026-11-24 事業主決定）：送信から24時間以内・同じ端末からだけ、線・時刻・メモを直せる。
// サーバー側は cidao passed-roads/route.ts の PATCH（合言葉なし＝deviceId と時間を確認）
const PASSED_ROADS_MINE_KEY = "cbi-disaster-passed-roads-mine-v1";
const OWNER_EDIT_MS = 24 * 60 * 60 * 1000;
function ownEditablePassedRoads() {
  try {
    const list = JSON.parse(localStorage.getItem(PASSED_ROADS_MINE_KEY) || "[]");
    const fresh = Array.isArray(list) ? list.filter(x => x && Date.now() - new Date(x.createdAt).getTime() < OWNER_EDIT_MS) : [];
    localStorage.setItem(PASSED_ROADS_MINE_KEY, JSON.stringify(fresh));
    return fresh;
  } catch { return []; }
}
// 端末の控えだけに頼ると、更新前に送った記録や保存が消えた端末で「✏ 直す」が出なかった（2026-11-24 事業主の実機で発生）。
// 一度でも記録したことのある端末（端末IDがある）だけ、サーバーに「この端末が24時間以内に送った記録」を聞いて控えを作り直す
async function syncOwnEditablePassedRoads() {
  const endpoint = String(APP_CONFIG.passedRoadsEndpoint || "").trim();
  let deviceId = "";
  try { deviceId = localStorage.getItem(PASSED_ROADS_KEY) || ""; } catch { return; }
  if (!endpoint || !/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) return;
  try {
    const response = await fetch(`${endpoint}${endpoint.includes("?") ? "&" : "?"}own=${encodeURIComponent(deviceId)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) return;
    const payload = await response.json();
    if (!Array.isArray(payload.own)) return;
    localStorage.setItem(PASSED_ROADS_MINE_KEY, JSON.stringify(payload.own.map(x => ({ id: String(x.id), createdAt: x.createdAt }))));
  } catch { /* 聞けなければ端末の控えのまま */ }
}

function isOwnEditablePassedRoad(id) {
  return ownEditablePassedRoads().some(x => String(x.id) === String(id));
}

function isOwnRecentPassedRoad(id) {
  return ownPassedRoads().some(x => x.id === id);
}

async function undoPassedRoad(id) {
  const endpoint = String(APP_CONFIG.passedRoadsEndpoint || "").trim();
  if (!endpoint) return;
  if (!window.confirm("この記録を取り消して地図から消します。よろしいですか？")) return;
  try {
    const url = `${endpoint}?id=${encodeURIComponent(id)}&deviceId=${encodeURIComponent(passedRoadDeviceId())}`;
    const response = await fetch(url, { method: "DELETE", headers: { Accept: "application/json" } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reasons = { too_late: "送信から10分を過ぎたため取り消せません（運営にご連絡ください）", not_found: "この端末から送った記録ではないため取り消せません" };
      throw new Error(reasons[payload.error] || payload.error || `HTTP ${response.status}`);
    }
    localStorage.setItem(PASSED_ROADS_OWN_KEY, JSON.stringify(ownPassedRoads().filter(x => x.id !== id)));
    setPassedRoadRecordStatus("取り消しました。地図から消えています。", "");
    await ensurePassedRoadsLayer(true);
  } catch (error) {
    setPassedRoadRecordStatus(`取り消せませんでした（${error?.message || "接続エラー"}）`, "error");
  }
}

// 状態文の下に「↩ 取り消す」を出す（左パネルと固定バーの両方）。id が無ければ消す
function setUndoLink(id) {
  [document.getElementById("passed-road-undo"), document.getElementById("quick-undo")].forEach(node => {
    if (!node) return;
    node.hidden = !id;
    node.innerHTML = id ? `間違えて送った？ <button type="button" class="undo-link" data-undo-id="${escapeAttribute(id)}">↩ この記録を取り消す（10分以内）</button>` : "";
  });
}

// ---- スマホ：画面下に固定した記録の帯と、地図の重なりを避ける（2026-11-24）----
// ① 地図の出典（Leaflet の部品・z-index 1000）が帯（900）の文字にかぶっていた → 下の部品を帯の高さ分だけ持ち上げる（CSS の --quick-bar-space）
// ② 吹き出しが地図の上端に収まるよう地図が動くと、吹き出しの下（「✏ この記録を直す」など）が帯の裏に入っていた → 帯の上に収める
function quickRecordBarRect() {
  const bar = document.getElementById("quick-record-bar");
  // 開いた枠は画面に固定、畳んだボタンは地図の右下（地図と一緒に動く）。PC では避けなくてよい
  if (!bar || bar.hidden || bar.classList.contains("view-off") || !window.matchMedia("(max-width: 820px)").matches) return null;
  const rect = bar.getBoundingClientRect();
  return rect.height > 0 ? rect : null;
}
// 記録のボタンを畳む／開く（2026-12-23 事業主決定：見るだけの人の邪魔をしない）。
// 送った結果・エラー・「取り消す」はこの中に出るので、setPassedRoadRecordStatus が文を出すときは自動で開く
function setQuickRecordOpen(open, focus = false) {
  const bar = document.getElementById("quick-record-bar");
  const toggle = document.getElementById("quick-record-toggle");
  if (!bar || !toggle) return;
  bar.classList.toggle("is-collapsed", !open);
  toggle.setAttribute("aria-expanded", String(open));
  if (focus) document.getElementById(open ? "quick-blocked-btn" : "quick-record-toggle")?.focus({ preventScroll: true });
  // 枠の高さだけ上げている左下の見出しを測り直す
  try { placePrefKiseiBadge(); placeFireWatchBadge(); } catch { /* 準備前 */ }
}
function syncQuickBarSpace() {
  // 地図の下端が帯より下にあるぶんだけ持ち上げる（ページを送ると変わるので、スクロールのたびに測り直す）
  // 畳んだボタンは出典の上に置いてあるので、持ち上げない
  const collapsed = document.getElementById("quick-record-bar")?.classList.contains("is-collapsed");
  const rect = collapsed ? null : quickRecordBarRect();
  const mapRect = map.getContainer().getBoundingClientRect();
  const space = rect ? Math.max(0, Math.min(mapRect.height - 80, Math.ceil(mapRect.bottom - rect.top + 6))) : 0;
  document.getElementById("map-pane")?.style.setProperty("--quick-bar-space", `${space}px`);
}
(() => {
  const bar = document.getElementById("quick-record-bar");
  if (bar && typeof ResizeObserver === "function") new ResizeObserver(syncQuickBarSpace).observe(bar);
  if (bar && typeof MutationObserver === "function") new MutationObserver(syncQuickBarSpace).observe(bar, { attributes: true, attributeFilter: ["hidden", "class"] });
  window.addEventListener("resize", syncQuickBarSpace);
  document.addEventListener("scroll", syncQuickBarSpace, { passive: true, capture: true });   // ページ・中の枠のどちらのスクロールも拾う
  syncQuickBarSpace();
  map.on("popupopen", event => {
    // Leaflet の自動の位置合わせ（autoPan）が終わってから測る
    setTimeout(() => {
      const el = event.popup?.getElement?.();
      const bar = quickRecordBarRect();
      if (!el || !bar || !map.hasLayer(event.popup)) return;
      const overflow = el.getBoundingClientRect().bottom - (bar.top - 8);
      if (overflow <= 0) return;
      // まずページを上へ送る（地図の上に余白があるうちは、地図を動かさずに済む）
      const mapTop = map.getContainer().getBoundingClientRect().top;
      const scroll = Math.min(overflow, Math.max(0, Math.floor(mapTop)));
      if (scroll > 0) window.scrollBy({ top: scroll, behavior: "auto" });
      const rest = el.getBoundingClientRect().bottom - (bar.top - 8);
      if (rest <= 0) return;
      // それでも足りなければ、吹き出しの上端が地図の上端を越えない範囲で地図を動かす
      const room = el.getBoundingClientRect().top - Math.max(0, map.getContainer().getBoundingClientRect().top) - 8;
      const dy = Math.min(rest, Math.max(0, Math.floor(room)));
      if (dy > 0) map.panBy([0, dy], { animate: false });
    }, 350);
  });
})();

// 記録を1件送る共通処理（GPSの現在地・軌跡・地図の長押しのいずれも同じ）
// ============================================================
// 🛣 記録した道を、道路に沿わせる（2026-09-24）
// 地図をタップしてなぞる方式では、始点と終点の2点だけで送られることが多く（実測で半数）、
// 曲がった道が直線で結ばれて畑や沼を突っ切って見えていた（途中のずれは中央値14m）。
// 送る直前に、OpenStreetMap の車道（simulation-data/road_risk.json・ODbL 1.0）で
// 点と点のあいだを道なりにたどって折れ線にする。
// ⚠ 迷ったら直さない。次のときは元のまま送る：
//    ・道路データがまだ読めていない（災害中に入力を待たせない）
//    ・端点の近く（30m）に車道がない（農道・堤防の上など）
//    ・道なりが直線の2.5倍を超える／元の線から100m以上離れる（別の道をたどった疑い）
// ============================================================
const SNAP_MAX_M = 30;         // 端点をここまで道路へ寄せる
const SNAP_DETOUR_MAX = 2.5;   // 直線距離の何倍までを同じ道とみなすか
const SNAP_DEVIATION_M = 100;  // 元の線からこれ以上離れたら使わない
const SNAP_MIN_LEG_M = 25;     // これより短い区間はそのまま
const SNAP_LEG_MAX_M = 3000;   // 1区間でたどる上限

let roadSnapSegments = null;   // [[lat,lon],[lat,lon]] の配列
let roadSnapLoading = null;

// 道路データを読む（凡例の「地形から見た冠水しやすさ」と同じファイル。1回だけ）
function ensureRoadSnapData() {
  if (roadSnapSegments) return Promise.resolve(roadSnapSegments);
  if (roadSnapLoading) return roadSnapLoading;
  roadSnapLoading = fetch("./simulation-data/road_risk.json", { headers: { Accept: "application/json" } })
    .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then(payload => {
      const q = payload.quantize || 100000;
      const segs = [];
      (payload.lines || []).forEach(entry => {
        let lat = entry[1], lon = entry[2];
        let prev = [lat / q, lon / q];
        for (let i = 3; i < entry.length; i += 2) {
          lat += entry[i]; lon += entry[i + 1];
          const next = [lat / q, lon / q];
          segs.push([prev, next]);
          prev = next;
        }
      });
      roadSnapSegments = segs;
      return segs;
    })
    .catch(() => { roadSnapLoading = null; return null; });
  return roadSnapLoading;
}

function snapMeters(a, b) {
  const my = 111320, mx = 111320 * Math.cos(a[0] * Math.PI / 180);
  return Math.hypot((b[0] - a[0]) * my, (b[1] - a[1]) * mx);
}

// なぞった線の周りだけを切り出して、小さな経路網を作る（全県ぶんを繋ぐと重い）
function buildLocalGraph(segments, bounds) {
  const adj = new Map();
  const key = p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  const pos = new Map();
  const link = (a, b) => {
    const ka = key(a), kb = key(b), w = snapMeters(a, b);
    if (!pos.has(ka)) pos.set(ka, a);
    if (!pos.has(kb)) pos.set(kb, b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push([kb, w]);
    adj.get(kb).push([ka, w]);
  };
  segments.forEach(([a, b]) => {
    if (a[0] < bounds.s || a[0] > bounds.n || a[1] < bounds.w || a[1] > bounds.e) return;
    const L = snapMeters(a, b);
    if (L <= 25) { link(a, b); return; }
    const n = Math.floor(L / 25) + 1;      // 長い直線にも寄せられるよう途中に点を足す
    let prev = a;
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const mid = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      link(prev, mid); prev = mid;
    }
    link(prev, b);
  });
  return { adj, pos };
}

function nearestGraphNode(graph, point) {
  let best = null, bd = Infinity;
  graph.pos.forEach((p, k) => {
    const d = snapMeters(point, p);
    if (d < bd) { bd = d; best = k; }
  });
  return { key: best, distance: bd };
}

// A*（限度を超えたら諦める）
function routeOnGraph(graph, startKey, goalKey, limitM) {
  const goal = graph.pos.get(goalKey);
  const g = new Map([[startKey, 0]]);
  const prev = new Map();
  const open = [[snapMeters(graph.pos.get(startKey), goal), startKey]];
  let guard = 0;
  while (open.length) {
    open.sort((x, y) => x[0] - y[0]);
    const [, k] = open.shift();
    if (k === goalKey) {
      const out = [k];
      let cur = k;
      while (prev.has(cur)) { cur = prev.get(cur); out.push(cur); }
      return out.reverse().map(x => graph.pos.get(x));
    }
    if (++guard > 20000) return null;
    const base = g.get(k) ?? Infinity;
    for (const [m, w] of (graph.adj.get(k) || [])) {
      const ng = base + w;
      if (ng > limitM) continue;
      if (ng < (g.get(m) ?? Infinity)) {
        g.set(m, ng); prev.set(m, k);
        open.push([ng + snapMeters(graph.pos.get(m), goal), m]);
      }
    }
  }
  return null;
}

/** なぞった線を道なりに直す。直せないときは元の線をそのまま返す */
async function snapPathToRoads(path) {
  try {
    if (!Array.isArray(path) || path.length < 2) return path;
    const segments = await ensureRoadSnapData();
    if (!segments) return path;
    const lats = path.map(p => p[0]), lons = path.map(p => p[1]);
    const pad = 0.012; // 約1.3km。遠回りの道も含めて切り出す
    const graph = buildLocalGraph(segments, {
      s: Math.min(...lats) - pad, n: Math.max(...lats) + pad,
      w: Math.min(...lons) - pad, e: Math.max(...lons) + pad
    });
    if (!graph.pos.size) return path;
    const out = [[path[0][0], path[0][1]]];
    for (let i = 0; i + 1 < path.length; i++) {
      const A = [Number(path[i][0]), Number(path[i][1])];
      const B = [Number(path[i + 1][0]), Number(path[i + 1][1])];
      const straight = snapMeters(A, B);
      if (straight < SNAP_MIN_LEG_M) { out.push([B[0], B[1]]); continue; }
      const na = nearestGraphNode(graph, A), nb = nearestGraphNode(graph, B);
      if (!na.key || !nb.key || na.distance > SNAP_MAX_M || nb.distance > SNAP_MAX_M) return path;
      const line = routeOnGraph(graph, na.key, nb.key, Math.min(SNAP_LEG_MAX_M, straight * SNAP_DETOUR_MAX));
      if (!line) return path;
      // 元の線から離れすぎていないか（別の道をたどった疑い）
      const my = 111320, mx = 111320 * Math.cos(A[0] * Math.PI / 180);
      const vy = (B[0] - A[0]) * my, vx = (B[1] - A[1]) * mx;
      const L2 = vy * vy + vx * vx;
      let far = 0;
      for (const k of line) {
        const wy = (k[0] - A[0]) * my, wx = (k[1] - A[1]) * mx;
        const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, (wy * vy + wx * vx) / L2));
        far = Math.max(far, Math.hypot(wy - t * vy, wx - t * vx));
      }
      if (far > SNAP_DEVIATION_M) return path;
      for (let k = 1; k < line.length; k++) out.push([Number(line[k][0].toFixed(6)), Number(line[k][1].toFixed(6))]);
      out[out.length - 1] = [B[0], B[1]];
    }
    const cleaned = [out[0]];
    for (let i = 1; i < out.length; i++) if (snapMeters(cleaned[cleaned.length - 1], out[i]) > 0.5) cleaned.push(out[i]);
    return cleaned.length >= 2 ? cleaned : path;
  } catch (error) {
    return path; // 直せなくても記録は必ず送る
  }
}


// 📷 記録に写真を1枚つける（2026-09-25）
// 台風25号の冠水地点の再募集で、写真があると場所と深さが伝わるため。
// サーバー側は「その記録を送った端末から・30分以内・1枚まで」しか受けない。
// ⚠ すぐ公開されるので、注意書き（顔・ナンバー・表札）は index.html に赤字で出してある。
const CITIZEN_PHOTO_MAX_PX = 1600;   // 長辺。これより大きい写真は縮めてから送る
const CITIZEN_PHOTO_QUALITY = 0.82;

// 写真を縮めて JPEG にする（通信量を減らし、位置情報などのExifも落ちる）
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) { reject(new Error("画像を選んでください")); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("写真を読めませんでした"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("写真を読めませんでした"));
      img.onload = () => {
        const scale = Math.min(1, CITIZEN_PHOTO_MAX_PX / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("写真を変換できませんでした"))),
          "image/jpeg", CITIZEN_PHOTO_QUALITY);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/** 送信した記録に写真をつける。失敗しても記録は残るので、知らせるだけにする */
async function attachCitizenPhoto(roadId) {
  const input = document.getElementById("citizen-road-photo");
  const file = input && input.files && input.files[0];
  if (!file || !roadId) return "";
  const endpoint = String(APP_CONFIG.passedRoadsEndpoint || "").trim();
  if (!endpoint) return "";
  try {
    const blob = await shrinkPhoto(file);
    const form = new FormData();
    form.append("roadId", String(roadId));
    form.append("deviceId", passedRoadDeviceId());
    form.append("image", blob, "photo.jpg");
    const response = await fetch(`${endpoint}/image`, { method: "POST", body: form });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reasons = {
        image_too_large: "写真が大きすぎました",
        too_late: "写真を付けられる時間（30分）を過ぎていました",
        too_many_images: "写真はすでに1枚付いています",
        forbidden: "この記録に写真を付けられませんでした"
      };
      return `（写真は付けられませんでした：${reasons[payload.error] || payload.error || response.status}）`;
    }
    return "写真も付けました。";
  } catch (error) {
    return `（写真は付けられませんでした：${(error && error.message) || "不明"}）`;
  } finally {
    if (input) input.value = "";
  }
}

async function submitPassedRoadRecord(record) {
  const endpoint = String(APP_CONFIG.passedRoadsEndpoint || "").trim();
  if (!endpoint) return { ok: false, error: "送信先が設定されていません" };
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      // 運営の合言葉がある端末は付けて送る（サーバーが連続記録の待ち時間を免除する）
      headers: { "Content-Type": "application/json", Accept: "application/json", ...(moderationKey() ? { "x-moderation-key": moderationKey() } : {}) },
      body: JSON.stringify({ deviceId: passedRoadDeviceId(), ...record })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reasons = {
        too_frequent: `前の記録からの待ち時間です。あと${Number.isFinite(Number(payload.retryAfterSeconds)) && Number(payload.retryAfterSeconds) > 0 ? Math.ceil(Number(payload.retryAfterSeconds)) : 120}秒ほど待って、もう一度送ってください（入力内容はそのままです）`,
        outside_inzai: "印西市の周辺ではないため受け付けられません",
        too_short: "記録が短すぎます（50m以上必要です）",
        too_long: "記録が長すぎます（30km以内で区切ってください）",
        stale_time: "24時間より前の時刻は記録できません",
        invalid_source_url: "SNSの投稿URLが正しくありません（https:// で始まるアドレスを1つだけ）"
      };
      return { ok: false, error: reasons[payload.error] || payload.error || `HTTP ${response.status}`,
        retryAfterSeconds: payload.error === "too_frequent" ? (Number.isFinite(Number(payload.retryAfterSeconds)) && Number(payload.retryAfterSeconds) > 0 ? Math.ceil(Number(payload.retryAfterSeconds)) : 120) : 0 };
    }
    if (payload.id) { rememberOwnPassedRoad(payload.id, payload.createdAt || new Date().toISOString()); setUndoLink(payload.id); }
    ensurePassedRoadsOverlayOn();
    await ensurePassedRoadsLayer(true);
    return { ok: true, payload };
  } catch (error) {
    return { ok: false, error: error?.message || "接続エラー" };
  }
}

function passedRoadDeviceId() {
  let id = localStorage.getItem(PASSED_ROADS_KEY);
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = `pr-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`.slice(0, 40);
    localStorage.setItem(PASSED_ROADS_KEY, id);
  }
  return id;
}

function passedRoadTier(endedAt) {
  const at = new Date(endedAt).getTime();
  const hours = Number.isFinite(at) ? (Date.now() - at) / 3600000 : Infinity;
  return PASSED_ROAD_TIERS.find(tier => hours <= tier.maxHours) || PASSED_ROAD_TIERS[PASSED_ROAD_TIERS.length - 1];
}

function formatAgo(value) {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}時間前`;
  return `${Math.floor(hours / 24)}日前`;
}

function setPassedRoadsStatus(text, isError) {
  const status = document.getElementById("passed-roads-status");
  if (!status) return;
  status.textContent = text;
  status.classList.toggle("is-error", Boolean(isError));
}

const MINTSUKU_URL = "https://mintsuku-chiba-kansuimap.com/";

// 通れない地点（冠水で止まった現在地・1点）。みんつくの赤い線と同じ意味なので、
// ポップアップから本家にも投稿できるよう導線を置く（本家に外部向けAPIはない）
// 通れない道は、みんつくへの投稿（renderKansuiLayer）と見た目をそろえる（2026-09-22）：
// 同じ赤・濃い＝対象日の記録／薄い＝それより前・1地点は白ふちの赤い丸
function blockedPointShape(road) {
  // 雨量でしぼり込み中は「その雨量で通れなかった記録」を日付をまたいで見比べるので、
  // 対象日より前でも薄くしない（2026-09-25 事業主指示：通れない・通れた道とも濃い色に）
  const isBefore = !isTargetDayRecord(road.endedAt);
  const isOld = isBefore && !rainFilterActive(); // 色だけ。吹き出しの文は isBefore で判定
  const marker = road.path.length > 1 ? L.polyline(road.path, {
    pane: "passedRoadsPane", renderer: passedRoadsRenderer, color: KANSUI_COLOR, weight: (isOld ? 4 : 6) + supportWeightBonus(road), opacity: isOld ? .5 : .95,
    dashArray: isCoarsePassedRoad(road) ? "10 7" : null
  }) : L.circleMarker(road.path[0], {
    pane: "passedRoadsPane", renderer: passedRoadsRenderer, radius: isOld ? 5 : 7, color: "#ffffff", weight: 2,
    fillColor: KANSUI_COLOR, fillOpacity: isOld ? .55 : .95
  });
  // SNSの通行情報は後から読み込まれるので、吹き出しは開くたびに組み立てる（解除の投稿を添えるため）
  marker.bindPopup(() =>
    `<strong>🚫 ${road.path.length > 1 ? "通れない道" : "通れない地点"}（市民の記録）</strong><br>` +
    `記録時刻 ${escapeHtml(formatDateTime(toDateTimeLocal(road.endedAt)) || "不明")}（${escapeHtml(formatAgo(road.endedAt))}）` +
    `・${escapeHtml(passedRoadSourceLabel(road))}` +
    (road.note ? `<br>メモ: ${escapeHtml(road.note)}` : "") +
    window.RoadRecordEditor.render(road) +
    `<br><span style="font-size:11px;">${isBefore
      ? "対象日より前の記録です。すでに通れるようになっている可能性があります。"
      : "この地図を見ている人が通れなかった場所を記録したものです。公式の通行止めではありません。"}</span>` +
    certaintyHtml(road) +
    rainVerdictHtml(road) +
    snsClearedNearHtml(road) +
    relatedHtmlFor(`passed:${road.id}`) +
    `<br><a href="${MINTSUKU_URL}" target="_blank" rel="noreferrer">みんつく千葉冠水マップにも投稿する ↗</a>` +
    profileButtonHtml("passed", road) +
    passedRoadHideButtonHtml(road)
  );
  return marker;
}

// ☔ 記録時刻の前後の雨（周辺4か所のアメダスの平均・2026-09-26 から。しくみは rain-logic.html）から「冠水による通れない」か「工事・事故など別の理由」かの目安を出す。
// 判定はサーバー（CiDAO）が保存時に行い、ここは表示だけ。確定ではないので言い切らない
const RAIN_VERDICTS = {
  // 判定のしくみは rain-logic.html（2026-09-26 作り直し：周辺4か所の平均・排水を超えた雨・降り続いた雨）
  flood_likely: { icon: "☔", label: "冠水のおそれ（雨による冠水と考えて矛盾しない）" },
  light_rain: { icon: "🌦", label: "小雨 → 冠水か別の理由かは判断保留" },
  no_rain: { icon: "🌤", label: "雨なし（3日間）→ 工事・事故など冠水以外の理由の可能性" },
  unknown: { icon: "❓", label: "雨量を取得できませんでした" }
};

function rainVerdictOf(road) {
  return RAIN_VERDICTS[road?.rain?.verdict] || RAIN_VERDICTS.unknown;
}

// ☔ 記録した時刻の雨量でしぼり込む（2026-09-23 中司さんの要望）。
// 3つとも押された状態（既定）はしぼり込みなし＝雨量を取れなかった記録も出す。
// 1つでも外すと、選んだ判定の記録だけを出す（雨量なし・取得失敗は外れる）。
// みんつくの投稿（kansui）は雨量を持たないため、しぼり込み中は地図に出さない（注記を凡例に出す）。
var rainVerdictFilter = { flood_likely: true, light_rain: true, no_rain: true };
// 💧 積算雨量のしぼり込み（2026-09-23 追加指示）。window は r1h／r3h／r24h、min は mm（null＝未指定）
// 2026-11-10：物差しの既定を「3日間（r72h）」に。「通れない」記録の9割は台風25号で、多くは雨が止んだ後に記録された
// （1時間雨量が1mm未満の記録が 111件中91件・24時間雨量が50mm未満が46件）。1時間・24時間で比べると、少ない雨で多くの道が
// 通れなくなったように見える。dry＝いま（過去3日間）ほぼ雨が降っていない＝赤い線を1本も出さない（冠水の用途を開いたとき）
// 2026-11-26：既定の物差しを「ここ数日の雨（api）」へ。記録ごとの判定（v2.1）と同じ、古い雨ほど小さく数えた合計（48時間で半分）。
// 3日間の単純な合計は、3日たつと急に0になり、判定（48時間で半分）と食い違っていた。帯・段階ボタン・スライダーをこの1つにそろえる。
// ⚠「雨なしの日は赤を出さない」（11-10 事業主決定）の判定は、これまでどおり3日間の合計（r72h < RAIN_DRY_MM）で行う。
var rainAmountFilter = { window: "api", at: null, dry: false };   // at＝雨量スライダーの位置（mm）。null＝使っていない（2026-10-25：以前の min「◯mm以上」から変更）
// ☔ いまの雨量への連動（中身は initRainPanel の下）。mode："now"＝いまの雨量に合わせている／"past"＝過去の記録を見ている（段階ボタン・スライダー）
var rainLive = { mode: "past", data: null, error: null, fetchedAt: 0, loading: null };
const RAIN_WINDOW_LABELS = { api: "ここ数日", r1h: "1時間", r3h: "3時間", r24h: "24時間", r72h: "3日間" };
// 「大雨」の目安（雨量スライダーの🔵＝大雨でも通れていた道に使う）。1時間20mmは排水が追いつく強さ（判定 v2.1 の基準）、
// 24時間100mmは台風25号級の大雨の目安（記録の24時間雨量は最大約320mm）。3時間は間をとった値。
// 3日間200mmは仮の値（台風25号は3日間300〜418mm。通れた記録274件のうち195件が200mm以上）
// ここ数日（api）150mmは仮の値（通れた記録276件のうち187件が150mm以上。3日間200mmのときの割合195/274とほぼ同じ）
const RAIN_HEAVY = { api: 150, r1h: 20, r3h: 50, r24h: 100, r72h: 200 };
// 段階が5mm刻みの物差し（目盛りが大きいもの）
const RAIN_COARSE_WINDOWS = ["api", "r24h", "r72h"];

// 直近3日間（72時間）の記録・投稿か。いまの雨量に連動中は、これらを雨量の比較から外して必ず出す
function isRecentRainIso(iso) {
  const time = Date.parse(iso || "");
  return Number.isFinite(time) && Date.now() - time < 72 * 60 * 60 * 1000;
}

function rainFilterActive() {
  return Object.values(rainVerdictFilter).some(on => !on) || rainAmountFilter.at !== null;
}

function passesRainFilter(road) {
  const rain = road?.rain;
  const win = rainAmountFilter.window;
  const value = rain ? rain[win] : undefined;
  const at = rainAmountFilter.at;   // null＝スライダーが最大（初期）
  if (Object.values(rainVerdictFilter).some(on => !on)) {
    if (!rain || !rain.verdict || !rainVerdictFilter[rain.verdict]) return false;
  }
  // いまの雨量に連動中は、直近3日間の記録を雨量にかかわらず出す（いま起きていること＝今日の「通れない」「通れた」を、
  // 過去との雨量の比較で消さない。雨なしの日でも、今日記録された通れない道は赤で出る・2026-11-10）
  if (rainLive && rainLive.mode === "now" && isRecentRainIso(road?.endedAt)) return true;
  if (passedRoadKindOf(road) === "blocked") {
    // 🔴通れない道＝その雨量「までに」通れなくなっていた記録（記録した時刻の雨量 ≦ スライダー。右へ動かすほど増える）。
    // 最大のときは、雨量が無い記録も含めてすべて（冠水実績）
    if (rainAmountFilter.dry) return false;   // いま雨が降っていない日は、赤い線を出さない（いま通れないと錯覚させない・2026-11-10）
    return at === null || (typeof value === "number" && value <= at);
  }
  // 🔵通れた道＝その雨量「でも」通れていた記録（記録した時刻の雨量 ≧ スライダー。右へ動かすほど減る）。
  // ただし大雨の目安（RAIN_HEAVY）より上は「大雨でも通れていた道」に固定する（最大でも、ほぼ確実に通れる道が残る）
  const threshold = Math.min(at === null ? Infinity : at, RAIN_HEAVY[win]);
  return typeof value === "number" && value >= threshold;
}

// しぼり込みの中身は凡例のボタン1つに畳んである（行が増えると地図が下がるため）。
// 何で絞っているかはボタンの文字で示す（例：💧 ☔🌦 ／ 24時間30mm以上）
function syncRainFilterNote() {
  const chip = document.getElementById("legend-rain-amount");
  const active = rainFilterActive();
  document.querySelectorAll("#rain-panel [data-rain]").forEach(button => {
    button.setAttribute("aria-pressed", String(Boolean(rainVerdictFilter[button.dataset.rain])));
  });
  if (!chip) return;
  const parts = [];
  if (Object.values(rainVerdictFilter).some(on => !on)) {
    parts.push(Object.keys(rainVerdictFilter).filter(key => rainVerdictFilter[key]).map(key => RAIN_VERDICTS[key].icon).join("") || "該当なし");
  }
  if (rainAmountFilter.at !== null) parts.push(rainAmountFilter.dry ? (rainLive.data ? "いま雨なし" : "いまの雨量を確認中") : `${RAIN_WINDOW_LABELS[rainAmountFilter.window]}${rainAmountFilter.at}mm`);
  chip.textContent = active ? `💧 ${parts.join(" ／ ")}` : "💧 雨量";
  chip.setAttribute("aria-pressed", String(active));
  chip.title = active
    ? "記録した時刻の雨量でしぼり込み中（みんつくの投稿は雨量が無いため、しぼり込み中は表示しません）。押すと変更・解除"
    : "記録した時刻の雨量でしぼり込む（雨の有無・積算雨量）";
}

function applyRainFilter() {
  syncRainFilterNote();
  renderKansuiLayer();
  renderPassedRoadsLayer();
  renderPassedRoadsList();
  syncRainSliderText();
}

function resetRainFilter() {
  Object.keys(rainVerdictFilter).forEach(key => { rainVerdictFilter[key] = true; });
  rainAmountFilter.at = null;
  rainAmountFilter.dry = false;
  rainAmountFilter.window = "api";   // 解除＝ここ数日・最大（これまでの記録すべて）へ。帯の「すべて」と同じ
  rainLive.mode = "past";
  syncRainSlider();
  applyRainFilter();
}

// 💧 雨量のパネル。期間・色の見方と同じ場所に出すので、開いたら他方を閉じる
// 💧 雨量スライダー（2026-10-25 事業主指示「雨量が増えれば冠水道路がどんどん増えていく表示に」）。
// 以前は「◯mm以上」でしぼり込み、数字を上げるほど件数が減った。スライダーの雨量を R とすると：
//   🔴 通れない道＝記録した時刻の雨量が R 以下の記録（その雨量までに通れなくなっていた道。R を上げるほど増える）
//   🔵 通れた道　＝記録した時刻の雨量が R 以上の記録（その雨量でも通れていた道。R を上げるほど減る）
// 雨量は記録した時刻までの積算（24時間が既定。1・3時間にも切替）。雨量を持たない記録は、スライダー使用中は出さない。
function rainWindowMax(win) {
  const values = (typeof passedRoadsData !== "undefined" && Array.isArray(passedRoadsData) ? passedRoadsData : [])
    .map(road => road.rain && road.rain[win]).filter(value => typeof value === "number");
  const step = RAIN_COARSE_WINDOWS.includes(win) ? 5 : 1;
  const max = values.length ? Math.max(...values) : 0;
  return Math.max(10, Math.ceil(max / step) * step);
}

function syncRainSlider() {
  const slider = document.getElementById("rain-slider");
  if (!slider) return;
  const win = rainAmountFilter.window;
  document.querySelectorAll("#rain-panel [data-rain-window]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.rainWindow === win));
  });
  slider.step = RAIN_COARSE_WINDOWS.includes(win) ? "5" : "1";
  slider.max = String(rainWindowMax(win));
  slider.value = rainAmountFilter.at === null ? slider.max : String(Math.min(rainAmountFilter.at, Number(slider.max)));
  syncRainSliderText();
}

function syncRainSliderText() {
  const valueNode = document.getElementById("rain-slider-value");
  const countNode = document.getElementById("rain-slider-count");
  const legendNode = document.getElementById("rain-slider-legend");
  const hintNode = document.getElementById("rain-slider-hint");
  if (!valueNode || !countNode) return;
  const win = rainAmountFilter.window;
  const at = rainAmountFilter.at;
  const heavy = `大雨（${RAIN_WINDOW_LABELS[win]}${RAIN_HEAVY[win]}mm以上）`;
  const dry = Boolean(rainAmountFilter.dry);
  valueNode.textContent = at === null ? `${RAIN_WINDOW_LABELS[win]}雨量：最大` : `${RAIN_WINDOW_LABELS[win]}雨量 ${at}mm${dry ? "（いま・雨なし）" : ""}`;
  if (legendNode) {
    legendNode.innerHTML = dry
      ? `<span class="rs-red">🔴 出していません（この3日間ほぼ雨が降っていないため）</span><span class="rs-blue">🔵 これまでに通れた記録のある道</span>`
      : at === null
      ? `<span class="rs-red">🔴 冠水実績のある道（すべて）</span><span class="rs-blue">🔵 ${heavy}でも通れていた道</span>`
      : `<span class="rs-red">🔴 この雨量までに通れなくなっていた道</span><span class="rs-blue">🔵 ${at >= RAIN_HEAVY[win] ? `${heavy}でも` : "この雨量でも"}通れていた道</span>`;
  }
  if (hintNode) {
    hintNode.textContent = at === null
      ? "いちばん右（最大）では、冠水実績のある道（みんつくの投稿を含む）と、大雨でも通れた道を出します。左へ動かすと、その雨量までの冠水と、その雨量でも通れた道に変わります。"
      : "右へ動かすほど、赤い道が増えます。みんつくの冠水は雨量が無いため、動かしている間は出しません（最大に戻すと出ます）。";
  }
  const shown = passedRoadsData.filter(road => passesWhenFilter(road.endedAt) && passedKindFilter[passedRoadKindOf(road)] && passesRainFilter(road));
  const red = shown.filter(road => passedRoadKindOf(road) === "blocked").length;
  countNode.textContent = `　この地図の記録 🔴 ${red}件　🔵 ${shown.length - red}件`;
  renderRainNowBar(red);   // 地図の上の帯（いまの雨量・表示中の内容）も同じ件数でそろえる
}

function initRainPanel() {
  const panel = document.getElementById("rain-panel");
  const chip = document.getElementById("legend-rain-amount");
  if (!panel || !chip) return;
  // ⚠ この初期化はファイル前半から呼ばれ、rainAmountFilter の代入（後方）はまだ走っていない。
  // var の巻き上げで宣言だけがあり値は undefined なので、既定値で読む（2026-09-23 に踏んだ）
  const state = () => (typeof rainAmountFilter !== "undefined" && rainAmountFilter) || { window: "api", at: null };
  const syncWindowButtons = () => {
    panel.querySelectorAll("[data-rain-window]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.rainWindow === state().window));
    });
  };
  chip.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      document.getElementById("range-panel")?.setAttribute("hidden", "");
      document.getElementById("color-guide")?.setAttribute("hidden", "");
      syncWindowButtons();
      syncRainSlider();
    }
    syncRainFilterNote();
  });
  panel.addEventListener("click", event => {
    const verdict = event.target.closest("[data-rain]");
    if (verdict) {
      rainVerdictFilter[verdict.dataset.rain] = verdict.getAttribute("aria-pressed") !== "true";
      applyRainFilter();
      return;
    }
    const win = event.target.closest("[data-rain-window]");
    if (win) {
      rainAmountFilter.window = win.dataset.rainWindow;
      rainAmountFilter.dry = false;   // 手で測り方を変えたら「いまの雨量に連動」をやめる（帯の「いま」で戻せる）
      rainLive.mode = "past";
      syncWindowButtons();
      syncRainSlider();   // 測り方が変わると雨量の目盛りも変わる（1時間は最大31mm、24時間は約320mm）
      if (rainAmountFilter.at !== null) {
        const slider = document.getElementById("rain-slider");
        const v = Number(slider?.value || 0);
        rainAmountFilter.at = slider && v >= Number(slider.max) ? null : v;
      }
      applyRainFilter();   // 大雨の目安（🔵）は測り方ごとに違うので、最大のときも描き直す
      return;
    }
    if (event.target.closest("#rain-apply")) {
      panel.hidden = true;
      return;
    }
    if (event.target.closest("#rain-clear")) {
      resetRainFilter();
    }
  });
  // スライダーを動かすたびに道を描き直す。全線を描き直すので 60ms まとめる（文字と件数はすぐ更新）
  let rainSliderTimer = null;
  panel.addEventListener("input", event => {
    if (event.target.id !== "rain-slider") return;
    rainAmountFilter.at = Number(event.target.value) >= Number(event.target.max) ? null : Number(event.target.value);   // 最大の位置は「最大（初期）」
    rainAmountFilter.dry = false;   // スライダーを手で動かしたら「いまの雨量に連動」をやめる（帯の「いま」で戻せる）
    rainLive.mode = "past";
    syncRainSliderText();
    clearTimeout(rainSliderTimer);
    rainSliderTimer = setTimeout(applyRainFilter, 60);
  });
  document.addEventListener("click", event => {
    if (panel.hidden) return;
    if (event.target.closest("#rain-panel") || event.target.closest("#legend-rain-amount")) return;
    panel.hidden = true;
  });
  syncWindowButtons();
}

// ─────────────────────────────────────────────────────────────
// ☔ いまの雨量に合わせて開く（2026-11-10 事業主指示「開いたらその時の雨量で過去の冠水、通れた道路を表示」）
// 冠水の用途（?mode=rain）に入るたびに、周辺4か所のアメダス（AMEDAS_STATIONS）の平均を取り、
//   過去3日間の合計が1mm未満 → 赤い線（通れない道・みんつくの冠水）を出さない（晴れの日に「いま通れない」と錯覚させない）
//   1mm以上               → 記録した時刻の3日間雨量が、いまの値以下の「通れない道」だけを赤で出す
//   取得できない           → これまでどおり全部を出し、帯に赤字で「取得できません」
// 地図の上の帯 #rain-now-bar に「いまの雨（1時間）／過去3日間の合計」と、段階ボタン（いま／もし3日間で100・200・300ミリ／すべて）。
// 3日間の合計＝いま・24時間前・48時間前の「24時間雨量」の和（アメダスに3日間雨量の項目は無い）。
// 記録側の雨量は場所ごとの重み付け平均、こちらは4か所の単純平均（市全体の目安）なので、数mmずれることがある。
// ─────────────────────────────────────────────────────────────
const RAIN_DRY_MM = 1;                       // 過去3日間の合計がこれ未満なら「雨なし」
const RAIN_NOW_TTL_MS = 5 * 60 * 1000;       // 取り直しの最短間隔（アメダスは10分ごとに更新）
const RAIN_NOW_STALE_MS = 30 * 60 * 1000;    // 取得に失敗したとき、これより古い値は使わない

function rainNowStamp(date) {
  // 気象庁のファイル名は日本時間。端末の時計の地域に左右されないよう、UTC に9時間を足して作る
  return new Date(date.getTime() + 9 * 3600 * 1000).toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

// ここ数日の雨（割り引いた合計・mm）。失敗しても例外にしない（null）
async function rainApiNow() {
  const endpoint = APP_CONFIG.rainNowEndpoint;
  if (!endpoint) return null;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) return null;
    const body = await response.json();
    return typeof body?.api === "number" ? body.api : null;
  } catch (error) {
    return null;
  }
}

// いまの物差し：ここ数日（api）が取れていればそれ、取れなければ3日間の合計
function rainLiveWindow() {
  return rainLive.data && typeof rainLive.data.api === "number" ? "api" : "r72h";
}

// 失敗しても例外にしない（rainLive.error に理由を入れる）。同時に2回は取りに行かない
function fetchRainNow(force) {
  if (!force && rainLive.data && Date.now() - rainLive.fetchedAt < RAIN_NOW_TTL_MS) return Promise.resolve(rainLive.data);
  if (rainLive.loading) return rainLive.loading;
  rainLive.loading = (async () => {
    try {
      const timeText = (await (await fetch(`https://www.jma.go.jp/bosai/amedas/data/latest_time.txt?_=${Date.now()}`, { cache: "no-store" })).text()).trim();
      const latest = new Date(timeText);
      if (Number.isNaN(latest.getTime())) throw new Error("観測時刻を取得できません");
      const maps = await Promise.all([0, 24, 48].map(async back => {
        const response = await fetch(`https://www.jma.go.jp/bosai/amedas/data/map/${rainNowStamp(new Date(latest.getTime() - back * 3600 * 1000))}.json`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }));
      const mean = (data, key) => {
        const values = AMEDAS_STATIONS.map(station => amedasValue(data[station.code], key)).filter(value => value !== null);
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
      };
      const days = maps.map(data => mean(data, "precipitation24h"));
      if (days.some(value => value === null)) throw new Error("観測値がありません");
      // ここ数日の雨（割り引いた合計）は CiDAO が記録の判定と同じ式で出す。取れなければ null（帯・段階は3日間の合計へ戻る）
      const api = await rainApiNow();
      rainLive.data = { at: latest.toISOString(), r1h: mean(maps[0], "precipitation1h"), r24h: days[0], r72h: days[0] + days[1] + days[2], api };
      rainLive.error = null;
      rainLive.fetchedAt = Date.now();
    } catch (error) {
      rainLive.error = error?.message || "接続エラー";
      if (Date.now() - rainLive.fetchedAt > RAIN_NOW_STALE_MS) rainLive.data = null;
    } finally {
      rainLive.loading = null;
    }
    return rainLive.data;
  })();
  return rainLive.loading;
}

// いまの雨量を、雨量のしぼり込み（rainAmountFilter）へ写す。冠水の用途で「いま」を選んでいるときだけ
function applyRainNow() {
  if (rainLive.mode !== "now" || currentView !== "rain") return;
  const data = rainLive.data;
  const win = rainLiveWindow();
  rainAmountFilter.window = win;
  if (!data) {
    // 取得中は赤を出さずに待つ。取得できないときは、これまでどおり全部を出す（帯に赤字で理由を出す）
    rainAmountFilter.at = rainLive.error ? null : 0;
    rainAmountFilter.dry = !rainLive.error;
  } else if (data.r72h < RAIN_DRY_MM) {
    rainAmountFilter.at = 0;
    rainAmountFilter.dry = true;
  } else {
    const at = Math.ceil(data[win]);
    // 記録の最大以上の雨は「最大」と同じ＝これまでの記録すべて（記録をまだ読み込んでいないときは比べない）
    rainAmountFilter.at = passedRoadsData.length && at >= rainWindowMax(win) ? null : at;
    rainAmountFilter.dry = false;
  }
  syncRainSlider();
  applyRainFilter();
}

function enterRainNow(force) {
  // 期間（⏱ 期間・台風25号など）を選んでいる間は、過去の記録を見ているので連動しない（applyRecordRange と対）
  if (recordWhenFilter.from !== null || recordWhenFilter.to !== null) { rainLive.autoPast = true; setRainStep("all"); return; }
  rainLive.mode = "now";
  applyRainNow();   // 手元の値ですぐ描く（まだ無ければ「確認中」＝赤なし）
  fetchRainNow(force).then(() => applyRainNow());
}

// 帯の段階ボタン：now＝いまの雨量へ戻す／100・200・250＝もしここ数日の雨がそれだけになったら／all＝これまでの記録すべて
// （2026-11-26 に物差しを「ここ数日」へ替え、段階を 100・200・300 → 100・200・250 に。台風25号の記録で 5・33・77・すべて111件に分かれる）
function setRainStep(step) {
  if (step === "now") { enterRainNow(false); return; }
  rainLive.mode = "past";
  rainAmountFilter.window = "api";
  rainAmountFilter.at = step === "all" ? null : Number(step);
  rainAmountFilter.dry = false;
  syncRainSlider();
  applyRainFilter();
}

function rainMmText(value) {
  if (typeof value !== "number") return "—";
  return value > 0 && value < 1 ? String(Math.round(value * 10) / 10) : String(Math.round(value));
}

// 地図の上の帯。⚠ 過去の記録を出しているときは、必ず「いま通れないわけではありません」を添える
function renderRainNowBar(red) {
  const bar = document.getElementById("rain-now-bar");
  if (!bar || !rainLive) return;
  const data = rainLive.data;
  const win = rainAmountFilter.window;
  const at = rainAmountFilter.at;
  const live = rainLive.mode === "now";
  let state = "past";
  let text = "";
  if (live && !data) {
    state = rainLive.error ? "error" : "loading";
    text = rainLive.error ? "これまでに通れなくなった記録のある道を、すべて赤で出しています。いま通れないとは限りません。" : "";
  } else if (live && rainAmountFilter.dry) {
    state = "dry";
    text = red > 0
      ? `この3日間ほぼ雨が降っていないため、過去の赤い線は出していません。直近3日間に記録された通れない道（🔴 ${red}件）だけを出しています。`
      : "この3日間ほぼ雨が降っていないため、赤い線（過去に通れなくなった道）は出していません。";
  } else if (live) {
    state = "rain";
    text = at === null
      ? "過去のどの記録よりも多い雨です。これまでに通れなくなった道を、すべて赤で出しています。"
      : `過去に、${win === "api" ? "ここ数日の雨" : "3日間の雨量"}がここまでのときに通れなくなった道を赤で表示中（🔴 ${red}件・直近3日間の記録を含む）。`;
  } else {
    text = at === null
      ? "過去の記録を表示中：これまでに通れなくなった記録のある道すべて。いま通れないわけではありません。"
      : `過去の記録を表示中：${RAIN_WINDOW_LABELS[win]}の雨量が${at}ミリまでのときに通れなくなった道（🔴 ${red}件）。いま通れないわけではありません。`;
  }
  bar.dataset.state = state;
  const numsNode = document.getElementById("rain-now-nums");
  if (numsNode) {
    if (data) {
      const time = new Date(data.at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" });
      // スマホでは1行に収める（出どころの長い説明は幅のある画面だけ。title にも入れる）
      const hasApi = typeof data.api === "number";
      const second = hasApi ? `ここ数日：${escapeHtml(rainMmText(data.api))}ミリ` : `過去3日間：${escapeHtml(rainMmText(data.r72h))}ミリ`;
      numsNode.innerHTML = `<strong>いまの雨：1時間に${escapeHtml(rainMmText(data.r1h))}ミリ／${second}</strong><span class="rain-now-src">（${escapeHtml(time)}時点<span class="rain-now-src-long">・周辺4か所のアメダスの平均</span>）</span>`;
      numsNode.title = hasApi
        ? `印西市内に気象庁の観測点がないため、周辺4か所（我孫子・佐倉・成田・船橋）のアメダスの重み付け平均です。ここ数日＝古い雨ほど小さく数えた合計（48時間前の雨は半分・96時間前は4分の1として足す）。記録の「冠水のおそれ」の判定と同じ数え方です。単純な3日間の合計は${rainMmText(data.r72h)}ミリ`
        : "印西市内に気象庁の観測点がないため、周辺4か所（我孫子・佐倉・成田・船橋）のアメダスの平均です。過去3日間＝直近72時間の合計";
    } else {
      numsNode.textContent = rainLive.error ? `⚠ いまの雨量を取得できません（${rainLive.error}）` : "いまの雨量を確認中…";
    }
  }
  const textNode = document.getElementById("rain-now-text");
  if (textNode) textNode.textContent = text;
  bar.querySelectorAll("[data-rain-step]").forEach(button => {
    const step = button.dataset.rainStep;
    const pressed = step === "now" ? live : !live && win === "api" && (step === "all" ? at === null : at === Number(step));
    button.setAttribute("aria-pressed", String(pressed));
  });
}

document.getElementById("rain-now-bar")?.addEventListener("click", event => {
  const button = event.target.closest("[data-rain-step]");
  if (button) setRainStep(button.dataset.rainStep);
});

// 📱 雨の日の1画面（2026-11-26 事業主決定・案A）。スマホ幅では帯を1行目（いまの雨の数値）だけにし、
// 「▾ くわしく」で説明文・段階ボタン・上の「見たいもの」の行をまとめて開く（隠すのは CSS・≤820px だけ。PC は変えない）。
// 開いたかどうかはその画面の間だけ覚える（sessionStorage）。開閉で地図の上の高さが変わるので、測り直して地図を描き直す。
(function initRainBarFold() {
  const bar = document.getElementById("rain-now-bar");
  const more = document.getElementById("rain-now-more");
  if (!bar || !more) return;
  const KEY = "cbi-disaster-rain-bar-open-v1";
  let open = false;
  try { open = sessionStorage.getItem(KEY) === "1"; } catch (error) { open = false; }
  const apply = () => {
    bar.classList.toggle("is-collapsed", !open);
    document.body.classList.toggle("rain-details-open", open);
    more.textContent = open ? "▴ とじる" : "▾ くわしく";
    more.setAttribute("aria-expanded", String(open));
    more.title = open ? "説明・段階ボタン・見たいものの行をしまう" : "説明・「もし◯ミリ」の段階ボタン・見たいものの行を出す";
    if (typeof syncViewChrome === "function") syncViewChrome();
    setTimeout(() => { if (typeof map !== "undefined" && map) map.invalidateSize(); }, 50);
  };
  more.addEventListener("click", event => {
    event.stopPropagation();
    open = !open;
    try { sessionStorage.setItem(KEY, open ? "1" : "0"); } catch (error) { /* 保存できなくても開閉はする */ }
    apply();
  });
  apply();
})();
// 開いたままの画面も、雨が強まれば赤が増えるように、10分ごとに取り直す（冠水の用途で「いま」を選んでいる間だけ）
setInterval(() => {
  if (currentView === "rain" && rainLive.mode === "now" && !document.hidden) fetchRainNow(true).then(() => applyRainNow());
}, 10 * 60 * 1000);

function rainVerdictHtml(road) {
  const rain = road?.rain;
  if (!rain) return "";
  const v = rainVerdictOf(road);
  const mm = x => (x === null || x === undefined ? "−" : `${x}mm`);
  // 2026-09-26 からの判定は理由（雨の強さ／降り続いた雨）と、割り引いた雨の合計も出す
  const basis = rain.basis === "intensity" ? "理由：排水が追いつく強さ（1時間20mm・台風25号の記録から逆算）を超える雨が、記録の前3時間にあった"
    : rain.basis === "aftermath" ? `理由：ここ数日に降り続いた雨の量が多い（割り引いた合計 ${mm(rain.api)}）。降っている間から、止んで水が引くまでの間にあたる`
    : "";
  const detail = rain.verdict === "unknown"
    ? ""
    : `<br><span style="font-size:11px;">${basis ? `${escapeHtml(basis)}<br>` : ""}記録時の雨量（アメダス${escapeHtml(rain.station || "")}・${escapeHtml(formatDateTime(toDateTimeLocal(rain.at)) || "")}）1時間 ${mm(rain.r1h)}／3時間 ${mm(rain.r3h)}／24時間 ${mm(rain.r24h)}${rain.r72h !== null && rain.r72h !== undefined ? `／72時間 ${mm(rain.r72h)}` : ""}${typeof rain.api === "number" ? `／ここ数日 ${mm(rain.api)}` : ""}</span>`;
  return `<br><strong>${v.icon} ${escapeHtml(v.label)}</strong>${detail}` +
    `<br><a href="./rain-logic.html" target="_blank" rel="noopener" style="font-size:11px;">この判定の考え方・数値を変えて試す ↗</a>`;
}

function passedRoadSourceLabel(road) {
  return road.source === "map" ? "地図で場所を指定（時刻は記録者の申告）" : "現地でGPS記録";
}

// 📏 確からしさ（2026-11-26）。1件だけの記録と、何件も重なる記録を同じ線で描かないため。
//   重なり＝同じ種類（通れない／通れた）の別の記録が、線の上の点の近く（約67mの升目とその隣＝おおむね100m以内）にある数（自分を含む）。伏せた記録は配信に来ない
//   粗い線＝始点と終点の2点だけの線（途中は道に沿っていない可能性がある）→ 破線
// 件数は表示のしぼり込み（期間・雨量）に関係なく、読み込んだ全記録で数える
const SUPPORT_CELL_DEG = 0.0006;   // 約67m（緯度）の升目。経度は ×1.23 で同じ長さにする
let passedRoadSupportCache = { data: null, length: -1, map: new Map() };
function passedRoadSupport(road) {
  const data = typeof passedRoadsData !== "undefined" && Array.isArray(passedRoadsData) ? passedRoadsData : [];
  if (passedRoadSupportCache.data !== data || passedRoadSupportCache.length !== data.length) {
    const cells = new Map();   // "種類|行|列" → 記録の id の集合
    const keysOf = r => {
      const pts = r.path.length > 30 ? r.path.filter((_, i) => i % Math.ceil(r.path.length / 30) === 0) : r.path;
      return new Set(pts.map(([lat, lon]) => `${passedRoadKindOf(r)}|${Math.floor(lat / SUPPORT_CELL_DEG)}|${Math.floor(lon / (SUPPORT_CELL_DEG * 1.23))}`));
    };
    const own = new Map();
    data.forEach(r => {
      if (!Array.isArray(r.path) || !r.path.length) return;
      const keys = keysOf(r);
      own.set(r.id, keys);
      keys.forEach(k => { if (!cells.has(k)) cells.set(k, new Set()); cells.get(k).add(r.id); });
    });
    const map = new Map();
    own.forEach((keys, id) => {
      const near = new Set([id]);
      keys.forEach(k => {
        const [kind, row, col] = k.split("|");
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
          const ids = cells.get(`${kind}|${Number(row) + dr}|${Number(col) + dc}`);
          if (ids) ids.forEach(other => near.add(other));
        }
      });
      map.set(id, near.size);
    });
    passedRoadSupportCache = { data, length: data.length, map };
  }
  return passedRoadSupportCache.map.get(road.id) || 1;
}
function isCoarsePassedRoad(road) {
  return Array.isArray(road.path) && road.path.length === 2;
}
// 重なりの数で線を太くする（1件＝そのまま・2件＝+1・3件以上＝+2）
function supportWeightBonus(road) {
  const n = passedRoadSupport(road);
  return n >= 3 ? 2 : n === 2 ? 1 : 0;
}
function certaintyHtml(road) {
  const n = passedRoadSupport(road);
  const kind = passedRoadKindOf(road) === "blocked" ? "通れない" : "通れた";
  const parts = [n >= 2 ? `この近く（おおむね100m以内）の${kind}記録：${n}件` : `この近く（おおむね100m以内）の${kind}記録はこの1件だけです`];
  if (isCoarsePassedRoad(road)) parts.push("始点と終点の2点だけの線です（破線）。途中は道に沿っていない可能性があります");
  return `<br><span class="passed-certainty" style="font-size:11px;">📏 ${parts.map(escapeHtml).join("。")}。</span>`;
}

function passedRoadShape(road) {
  if (road.kind === "blocked") return blockedPointShape(road);
  const tier = passedRoadTier(road.endedAt);
  const isBefore = isBeforeEvent(road.endedAt);
  const isOld = isBefore && !rainFilterActive(); // 雨量しぼり込み中は薄くしない（色だけ。吹き出しの文は isBefore で判定）
  const line = road.path.length === 1
    ? L.marker(road.path[0], {
        pane: "passedRoadsPane", renderer: passedRoadsRenderer,
        icon: L.divIcon({ className: "", html: `<div class="passed-gps-point${isOld ? " is-old" : ""}" aria-label="通れた地点"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] })
      })
    : L.polyline(road.path, { pane: "passedRoadsPane", renderer: passedRoadsRenderer, color: tier.color, weight: (isOld ? 4 : tier.weight) + supportWeightBonus(road), opacity: isOld ? 0.4 : 0.9, dashArray: isCoarsePassedRoad(road) ? "10 7" : null });
  // 関連（SNS・役所の発表）を添えるため、吹き出しは開くたびに組み立てる
  line.bindPopup(() =>
    `<strong>🔵 ${escapeHtml(tier.label)}</strong><br>` +
    `通れた時刻 ${escapeHtml(formatDateTime(toDateTimeLocal(road.endedAt)) || "不明")}（${escapeHtml(formatAgo(road.endedAt))}）<br>` +
    (road.path.length === 1 ? "地点の記録" : `距離 約${Math.round(road.lengthM || 0)}m`) +
    `・${escapeHtml(passedRoadSourceLabel(road))}` +
    (road.note ? `<br>メモ: ${escapeHtml(road.note)}` : "") +
    window.RoadRecordEditor.render(road) +
    `<br><span style="font-size:11px;">${isBefore
      ? "今回の大雨より前の記録です。冠水時に通れた実績として残していますが、より強い雨では冠水することがあります。"
      : "この地図を見ている人が通れた道を記録したものです。現在の安全や通行可否を保証するものではありません。"}</span>` +
    certaintyHtml(road) +
    rainAmountHtml(road) +
    relatedHtmlFor(`passed:${road.id}`) +
    profileButtonHtml("passed", road) +
    passedRoadHideButtonHtml(road)
  );
  return line;
}

// 運営の合言葉がある端末だけ、いたずら・誤った記録を地図から伏せるボタンを出す（冠水の投稿と同じ作り）
function passedRoadHideButtonHtml(road) {
  // 記録した本人（同じ端末・24時間以内）には「✏ 直す」を出す（運営の端末では運営のボタンを出す）
  if (!moderationKey() && road?.id != null && isOwnEditablePassedRoad(road.id)) {
    return `<br><button type="button" class="kansui-hide-btn" data-passed-own-edit="${escapeAttribute(String(road.id))}">✏ この記録を直す（線・時刻・メモ／送信から24時間以内）</button>`;
  }
  return moderationKey() && road?.id != null
    ? `<br><button type="button" class="kansui-hide-btn" data-passed-edit="${escapeAttribute(String(road.id))}">✏ 時刻・メモを直す（運営）</button>` +
      `<br><button type="button" class="kansui-hide-btn" data-passed-reshape="${escapeAttribute(String(road.id))}">${road.path.length > 1 ? "📐 線を直す（点を動かす・運営）" : "📍 位置を直す（点を動かす・運営）"}</button>` +
      `<br><button type="button" class="kansui-hide-btn" data-passed-hide="${escapeAttribute(String(road.id))}">🗑 この記録を地図から伏せる（運営）</button>`
    : "";
}

// 通れた道：どのくらいの雨で通れたかの参考に、記録時刻の雨量（周辺4か所の平均）だけを添える（2026-09-22）。
// 「冠水の可能性」の判定は通れない記録のためのものなので、ここには出さない
function rainAmountHtml(road) {
  const rain = road?.rain;
  if (!rain || rain.verdict === "unknown" || !rain.station) return "";
  const mm = x => (x === null || x === undefined ? "−" : `${x}mm`);
  return `<br><span style="font-size:11px;">☔ 記録時の雨量（アメダス${escapeHtml(rain.station)}・${escapeHtml(formatDateTime(toDateTimeLocal(rain.at)) || "")}）1時間 ${mm(rain.r1h)}／3時間 ${mm(rain.r3h)}／24時間 ${mm(rain.r24h)}</span>`;
}

// 記録の絞り込み（凡例バーのチップ）。「本日」「過去の実績」はどちらも既定ON。
// from / to（ミリ秒）を入れると、そちらが優先される（⏱ 期間・2026-09-21 追加）
const recordWhenFilter = { today: true, past: true, from: null, to: null, label: "" };

// その記録が対象日のものか。対象日を変えれば、その日の記録が「本日」側になる
function isTargetDayRecord(iso) {
  const key = String(toDateTimeLocal(iso) || "").slice(0, 10);
  const target = document.getElementById("incident-date")?.value || todayJst();
  return Boolean(key) && key === target;
}

function passesWhenFilter(iso) {
  const time = Date.parse(iso || "");
  // 期間を指定しているあいだは「本日／過去の実績」ではなく期間だけで絞る
  if (recordWhenFilter.from !== null || recordWhenFilter.to !== null) {
    if (!Number.isFinite(time)) return false;
    if (recordWhenFilter.from !== null && time < recordWhenFilter.from) return false;
    if (recordWhenFilter.to !== null && time > recordWhenFilter.to) return false;
    return true;
  }
  return isTargetDayRecord(iso) ? recordWhenFilter.today : recordWhenFilter.past;
}

// SNSの投稿用：期間（台風25号・8月豪雨・⏱ 期間）を選んでいるときはその期間で、選んでいないときは対象日の投稿だけ。
// 「過去の実績」は市民の記録の実績を見るためのもので、SNSの古い投稿はそこに含めない（2026-09-28 事業主指示）
// 対象日が今日のときは直近24時間の投稿も出す（日付が変わった直後に、夜中の投稿が消えないように。2026-09-28 事業主指示）
const SNS_RECENT_MS = 24 * 60 * 60 * 1000;
function snsRecentMode() {
  return recordWhenFilter.from === null && recordWhenFilter.to === null && snsTargetIsToday();
}
function snsTargetIsToday() {
  return (document.getElementById("incident-date")?.value || todayJst()) === todayJst();
}
function passesSnsWhenFilter(iso) {
  if (recordWhenFilter.from !== null || recordWhenFilter.to !== null) return passesWhenFilter(iso);
  if (!recordWhenFilter.today) return false;
  if (isTargetDayRecord(iso)) return true;
  const time = Date.parse(iso || "");
  return snsTargetIsToday() && Number.isFinite(time) && Date.now() - time <= SNS_RECENT_MS;
}

// ⏱ 期間の絞り込み。災害中は「直近3時間」をすぐ押せることが大事なので、
// よく使う範囲のボタンと、開始・終了の手入力の両方を出す（2026-09-21 中司さんの要望）
// 災害ごとのボタン（2026-09-23 事業主指示）。「8月の豪雨」「台風25号」の記録だけを一発で見る。
// 期間は、みんつくの投稿数とCBIの記録数の山から決めた（8/24 428件・8/25 2371件・8/26 795件・
// 8/27 464件・8/28 95件／9/20 147件・9/21 463件、CBIの記録は9/21〜9/23で256件）。
// 終わりが null の災害（進行中）は「今まで」の意味になる。
// 定数ではなく関数にしてある：初期化（ファイル前半の initRecordEvents()）から呼ぶため。
// const で書くと、宣言より前に呼ばれて TDZ エラーになり、以降の初期化が全部止まる（2026-09-23 に踏んだ）
// link：押したときに凡例の下に出す市の発表（2026-09-28 事業主指示）。
// 台風25号は被害の概要の資料が回ごとに増えるので、PDFではなく本部会議のページへ。
// 8月豪雨は市に被害状況のページが無いため、支援・手続きのページへ（2026-09-28 事業主決定）
function recordEvents() {
  return {
    aug2026: { label: "8月豪雨", from: "2026-08-24T00:00:00+09:00", to: "2026-08-29T00:00:00+09:00",
      link: { text: "📄 8月千葉豪雨の支援・手続き（印西市）", href: "https://www.city.inzai.lg.jp/bousaiportal/0000022367.html" } },
    typhoon25: { label: "台風25号", from: "2026-09-20T00:00:00+09:00", to: null,
      link: { text: "📄 台風25号の被害状況（最新版・印西市）", href: "https://www.city.inzai.lg.jp/0000022615.html" } },
  };
}

function syncEventChips() {
  let active = null;
  document.querySelectorAll("#map-legend [data-event]").forEach(button => {
    const event = recordEvents()[button.dataset.event];
    const on = Boolean(event) && recordWhenFilter.label === event.label;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    if (on) active = event;
  });
  const link = document.getElementById("legend-event-link");
  if (!link) return;
  if (active && active.link) {
    link.textContent = `${active.link.text} ↗`;
    link.href = active.link.href;
    link.hidden = false;
  } else {
    link.hidden = true;
  }
}

function initRecordEvents() {
  document.querySelectorAll("#map-legend [data-event]").forEach(button => {
    button.addEventListener("click", () => {
      const event = recordEvents()[button.dataset.event];
      if (!event) return;
      // もう一度押したら解除（「本日／過去の実績」に戻る）
      if (recordWhenFilter.label === event.label) applyRecordRange(null, null, "");
      else applyRecordRange(Date.parse(event.from), event.to ? Date.parse(event.to) : null, event.label);
      document.getElementById("range-panel")?.setAttribute("hidden", "");
    });
  });
  // ここで syncEventChips() は呼ばない。初期化はファイル前半で走るため、
  // 後ろで宣言している recordWhenFilter に触れると TDZ で全体が止まる（2026-09-23 に踏んだ）。
  // 押した状態は applyRecordRange のたびに合わせている
  // 決壊の層を利用者が自分で ON／OFF したときの印（自動の box.click() は isTrusted が false なので除く）。
  // 中の変数は押されたときに初めて読むので、初期化の順序の問題は起きない
  document.querySelector('input[data-overlay="leveeBreach"]')?.addEventListener("change", event => {
    if (!event.isTrusted) return;
    if (event.target.checked) leveeBreachAuto = false;                     // 手で ON にした：期間を外しても残す
    else if (leveeBreachPeriodMatches()) leveeBreachUserOff = true;        // 期間のあいだに手で外した：出し直さない
  });
}

function applyRecordRange(from, to, label) {
  // 通行止め（役所の発表）も同じ期間で絞る（2026-09-23 事業主指示A）
  if (typeof roadClosuresData !== "undefined" && roadClosuresData) setTimeout(() => renderRoadClosures(), 0);
  recordWhenFilter.from = from;
  recordWhenFilter.to = to;
  recordWhenFilter.label = label || "";
  // 期間を選ぶのは過去の記録を見るとき。いまの雨量に連動したままだと赤が出ないので、期間を選んだら「すべて」へ切り替え、
  // 期間を外したら「いま」へ戻す（冠水の用途のときだけ・2026-11-10）
  if (currentView === "rain") {
    if ((from !== null || to !== null) && rainLive.mode === "now") { rainLive.autoPast = true; setRainStep("all"); }
    else if (from === null && to === null && rainLive.autoPast) { rainLive.autoPast = false; enterRainNow(false); }
  }
  const chip = document.getElementById("legend-range");
  if (chip) {
    chip.textContent = label ? `⏱ ${label}` : "⏱ 期間";
    chip.setAttribute("aria-pressed", label ? "true" : "false");
  }
  // 期間を使っているあいだは「本日／過去の実績」を押せなくする（どちらが効いているか分からなくなるため）
  document.querySelectorAll("#map-legend [data-when]").forEach(button => {
    button.disabled = Boolean(label);
    button.classList.toggle("is-muted", Boolean(label));
  });
  if (typeof syncEventChips === "function") syncEventChips();
  renderKansuiLayer();
  renderPassedRoadsLayer();
  if (snsRoadsLoaded) renderSnsRoads();
  syncLeveeBreachWithPeriod();
}

// 北印旛沼の決壊の層は、既定では出さず、「台風25号」ボタンか「⏱ 期間」で、決壊していた期間と重なる期間を選んで
// 通れた道・通れない道・通行止めを出したときに、一緒に出す（2026-10-09 事業主指示）。期間を外すと自動で消える。
// 決壊していた期間＝9/22の決壊から、荒締切が全箇所で完了した10/3まで（levee-breaches.json の recovery と同じ事実）。
// 新しい決壊を足すときは、この期間も事象ごとに持たせること。
const LEVEE_BREACH_PERIOD = { from: Date.parse("2026-09-22T00:00:00+09:00"), to: Date.parse("2026-10-04T00:00:00+09:00") };
let leveeBreachAuto = false;      // 期間の選択で自動的に ON にしている間 true
let leveeBreachUserOff = false;   // 期間のあいだに利用者が自分で外した（同じ期間のあいだは出し直さない）

function leveeBreachPeriodMatches() {
  const { from, to } = recordWhenFilter;
  if (from === null && to === null) return false;   // 期間を選んでいない（本日／過去の実績）
  const start = from === null ? -Infinity : from;
  const end = to === null ? Infinity : to;           // 終わりが null の災害（台風25号）は「今まで」
  return start < LEVEE_BREACH_PERIOD.to && end > LEVEE_BREACH_PERIOD.from;
}

function syncLeveeBreachWithPeriod() {
  const box = document.querySelector('input[data-overlay="leveeBreach"]');
  if (!box) return;
  if (leveeBreachPeriodMatches()) {
    if (!box.checked && !leveeBreachUserOff) { box.click(); leveeBreachAuto = true; }
  } else {
    leveeBreachUserOff = false;
    if (leveeBreachAuto && box.checked) box.click();   // 自動で出していた分だけ戻す（手で ON にした分は残す）
    leveeBreachAuto = false;
  }
}

function toLocalInputValue(ms) {
  const d = new Date(ms - new Date().getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

// ⓘ 色の見方のパネル。期間のパネルと同じ場所に出すので、片方を開いたらもう片方は閉じる
function initColorGuide() {
  const panel = document.getElementById("color-guide");
  const chip = document.getElementById("legend-colors");
  if (!panel || !chip) return;
  chip.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    chip.setAttribute("aria-pressed", String(!panel.hidden));
    if (!panel.hidden) {
      document.getElementById("range-panel")?.setAttribute("hidden", "");
      document.getElementById("rain-panel")?.setAttribute("hidden", "");
    }
  });
  document.getElementById("legend-range")?.addEventListener("click", () => {
    panel.hidden = true;
    chip.setAttribute("aria-pressed", "false");
  });
  document.addEventListener("click", event => {
    if (panel.hidden) return;
    if (event.target.closest("#color-guide") || event.target.closest("#legend-colors")) return;
    panel.hidden = true;
    chip.setAttribute("aria-pressed", "false");
  });
}


// ============================================================
// 🔍 場所をさがす（2026-09-23）
// 「報告のあった冠水場所を探すのが大変」（中司さん）への対応。
//   ・地名／駅／施設名 → 国土地理院の住所検索（CORS 可・費用0）で座標を得て地図を動かす
//   ・記録のメモ、アンダーパスの名前、避難所の名前 → この画面が持っているデータから探す
// 飛んだ先では、半径500mにある記録の件数を地図上端の帯に出す（探す手間を減らすため）。
// ============================================================
const PLACE_SEARCH_URL = "https://msearch.gsi.go.jp/address-search/AddressSearch?q=";
const PLACE_NEAR_RADIUS_M = 500;
let placeSearchMarker = null;
let placeSearchTimer = null;
let placeSearchSeq = 0;

function metersBetween(aLat, aLon, bLat, bLon) {
  const dLat = (bLat - aLat) * 111320;
  const dLon = (bLon - aLon) * 111320 * Math.cos((aLat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

function nearbyRecordCounts(lat, lon, radius = PLACE_NEAR_RADIUS_M) {
  const counts = { blocked: 0, passed: 0, kansui: 0 };
  const hit = path => Array.isArray(path)
    && path.some(point => metersBetween(lat, lon, Number(point[0]), Number(point[1])) <= radius);
  (passedRoadsData || []).forEach(road => {
    if (!hit(road.path)) return;
    if (passedRoadKindOf(road) === "blocked") counts.blocked += 1;
    else counts.passed += 1;
  });
  (kansuiData || []).forEach(road => { if (hit(road.path)) counts.kansui += 1; });
  return counts;
}

function jumpToPlace(lat, lon, label) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  userMovedMap = true;   // 検索で動かした後は、初期表示の自動あわせを止める
  map.flyTo([lat, lon], Math.max(map.getZoom(), 16), { duration: 0.6 });
  if (placeSearchMarker) map.removeLayer(placeSearchMarker);
  placeSearchMarker = L.marker([lat, lon], {
    icon: L.divIcon({ className: "", html: '<div class="place-pin" aria-hidden="true">📍</div>', iconSize: [26, 26], iconAnchor: [13, 24] }),
    zIndexOffset: 1000,
  }).addTo(map);
  const c = nearbyRecordCounts(lat, lon);
  const near = (c.blocked + c.passed + c.kansui)
    ? `半径${PLACE_NEAR_RADIUS_M}m：通れない道 ${c.blocked + c.kansui}件・通れた道 ${c.passed}件`
    : `半径${PLACE_NEAR_RADIUS_M}m に記録はありません`;
  placeSearchMarker.bindPopup(`<strong>${escapeHtml(label)}</strong><br><span style="font-size:11.5px;">${escapeHtml(near)}</span>`).openPopup();
  const status = document.getElementById("map-status");
  if (status) status.textContent = `🔍 ${label}　${near}`;
}

function placeHitHtml(item) {
  return `<button type="button" class="place-hit" data-place-lat="${item.lat}" data-place-lon="${item.lon}"` +
    (item.roadId != null ? ` data-place-road="${escapeAttribute(String(item.roadId))}"` : "") +
    ` data-place-label="${escapeAttribute(item.label)}">${escapeHtml(item.label)}` +
    (item.sub ? `<span class="ph-sub">${escapeHtml(item.sub)}</span>` : "") + `</button>`;
}

function searchLocalRecords(query) {
  const q = query.toLowerCase();
  const hits = [];
  (passedRoadsData || []).forEach(road => {
    const note = String(road.note || "");
    if (!note.toLowerCase().includes(q)) return;
    const kind = passedRoadKindOf(road) === "blocked" ? "🚫 通れない道" : "🔵 通れた道";
    const mid = road.path?.[Math.floor((road.path.length - 1) / 2)];
    if (!mid) return;
    hits.push({ label: `${kind}　${note}`, sub: formatDateTime(toDateTimeLocal(road.endedAt)) || "",
                lat: Number(mid[0]), lon: Number(mid[1]), roadId: road.id });
  });
  (typeof roadFloodSites !== "undefined" ? roadFloodSites : []).forEach(site => {
    const text = `${site.name} ${site.city} ${site.route}`.toLowerCase();
    if (!text.includes(q)) return;
    hits.push({ label: `🚇 ${site.name}`, sub: `${site.city}　${site.route}`, lat: site.lat, lon: site.lng });
  });
  (shelterPayload?.shelters || []).forEach(shelter => {
    const text = `${shelter.name || ""} ${shelter.address || ""}`.toLowerCase();
    if (!text.includes(q)) return;
    const lat = Number(shelter.latitude), lon = Number(shelter.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    hits.push({ label: `🏫 ${shelter.name}`, sub: shelter.address || "避難所", lat, lon });
  });
  return hits.slice(0, 8);
}

async function searchPlaceNames(query) {
  const response = await fetch(PLACE_SEARCH_URL + encodeURIComponent(query), { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const rows = await response.json();
  const seen = new Set();
  return (Array.isArray(rows) ? rows : [])
    .map(row => ({
      label: String(row?.properties?.title || "").trim(),
      lat: Number(row?.geometry?.coordinates?.[1]),
      lon: Number(row?.geometry?.coordinates?.[0]),
    }))
    .filter(item => item.label && Number.isFinite(item.lat) && Number.isFinite(item.lon))
    .filter(item => (seen.has(item.label) ? false : seen.add(item.label)))
    // 千葉県のものを先に（同じ地名が全国にあるため）
    .sort((a, b) => Number(b.label.startsWith("千葉県")) - Number(a.label.startsWith("千葉県")))
    .slice(0, 8);
}

// OpenStreetMap（Nominatim）。国土地理院に無い「お店・橋・公園・名所」の名前を探せる。
// 利用規約で1秒1回まで・自動補完（入力のたびの検索）は禁止のため、押したときだけ1回呼ぶ。
// 出典表示（© OpenStreetMap contributors）を結果に添える。
const OSM_SEARCH_URL = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&accept-language=ja&countrycodes=jp&q=";
// 千葉県のあたりを先に見る（bounded=0 なので、外の候補も後ろに出る）
const OSM_VIEWBOX = "&viewbox=139.70,36.10,140.90,35.40";

async function searchOsmPlaces(query) {
  const response = await fetch(OSM_SEARCH_URL + encodeURIComponent(query) + OSM_VIEWBOX, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const rows = await response.json();
  return (Array.isArray(rows) ? rows : [])
    .map(row => {
      const full = String(row?.display_name || "");
      const parts = full.split("、").length > 1 ? full.split("、") : full.split(", ");
      return {
        label: (parts[0] || full).trim(),
        sub: parts.slice(1, 4).join(" ").trim(),
        lat: Number(row?.lat),
        lon: Number(row?.lon),
      };
    })
    .filter(item => item.label && Number.isFinite(item.lat) && Number.isFinite(item.lon))
    // 同じ名前・ほぼ同じ場所のものが2件以上返ることがあるので1件にまとめる
    .filter((item, index, all) => index === all.findIndex(other => other.label === item.label
      && Math.abs(other.lat - item.lat) < 0.002 && Math.abs(other.lon - item.lon) < 0.002))
    .slice(0, 8);
}

async function runOsmSearch(query) {
  const results = document.getElementById("place-results");
  const more = document.getElementById("place-more");
  if (!results) return;
  if (more) { more.disabled = true; more.textContent = "OpenStreetMap を探しています…"; }
  let rows = [];
  let failed = "";
  try {
    rows = await searchOsmPlaces(query);
  } catch (error) {
    failed = error?.message || "接続エラー";
  }
  const block = rows.length
    ? `<p class="place-group">お店・目印（OpenStreetMap）</p>${rows.map(placeHitHtml).join("")}` +
      `<p class="place-credit">© OpenStreetMap contributors</p>`
    : `<p class="place-group">${failed ? `OpenStreetMap を探せませんでした（${escapeHtml(failed)}）` : "OpenStreetMap にも見つかりませんでした"}</p>`;
  if (more) more.remove();
  results.insertAdjacentHTML("beforeend", block);
}

// 💬 要望を送る（2026-09-28 事業主決定A）。使いながらその場で送れるよう、凡例の列から開く。
// 匿名（端末の乱数IDだけ）。場所は現在地ではなく「地図の真ん中」を、チェックが入っているときだけ添える
function initFeedback() {
  const panel = document.getElementById("feedback-panel");
  const chip = document.getElementById("legend-feedback");
  const body = document.getElementById("feedback-body");
  const count = document.getElementById("feedback-count");
  const withPlace = document.getElementById("feedback-with-place");
  const send = document.getElementById("feedback-send");
  const status = document.getElementById("feedback-status");
  if (!panel || !chip || !body || !send || !status) return;
  const setStatus = (text, kind) => {
    status.textContent = text;
    status.className = `feedback-status${kind ? ` is-${kind}` : ""}`;
  };
  const close = () => { panel.hidden = true; chip.setAttribute("aria-pressed", "false"); };
  chip.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    chip.setAttribute("aria-pressed", panel.hidden ? "false" : "true");
    if (!panel.hidden) {
      // 同じ場所に出るほかのパネルは閉じる
      for (const id of ["place-panel", "color-guide", "range-panel", "rain-panel"]) document.getElementById(id)?.setAttribute("hidden", "");
      document.getElementById("legend-place")?.setAttribute("aria-pressed", "false");
      if (hazardPickMode) setHazardPickMode(false);
      body.focus();
    }
  });
  document.getElementById("feedback-close")?.addEventListener("click", close);
  document.addEventListener("click", event => {
    if (panel.hidden) return;
    if (event.target.closest("#feedback-panel") || event.target.closest("#legend-feedback")) return;
    close();
  });
  body.addEventListener("input", () => { if (count) count.textContent = String(body.value.length); });
  send.addEventListener("click", async () => {
    const text = body.value.trim();
    if (text.length < 2) { setStatus("要望を入れてください。", "error"); body.focus(); return; }
    const endpoint = String(APP_CONFIG.feedbackEndpoint || "").trim();
    if (!endpoint) { setStatus("送り先が設定されていません。", "error"); return; }
    const payload = { deviceId: passedRoadDeviceId(), body: text, appVersion: APP_CONFIG.appVersion || "" };
    if (withPlace?.checked) {
      const center = map.getCenter();
      payload.lat = center.lat;
      payload.lon = center.lng;
      payload.zoom = map.getZoom();
    }
    send.disabled = true;
    setStatus("送っています…");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json().catch(() => ({}));
      if (response.status === 429) {
        setStatus(`続けて送れるのは1分ごとです。あと${Number(result.retryAfterSeconds) || 60}秒ほど待ってから送ってください（書いた文は残してあります）。`, "error");
        return;
      }
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      body.value = "";
      if (count) count.textContent = "0";
      setStatus("送りました。ありがとうございます。いただいた声をもとに直していきます。", "ok");
    } catch (error) {
      setStatus(`送れませんでした（${error?.message || "接続エラー"}）。書いた文は残してあります。少し待ってからもう一度お試しください。`, "error");
    } finally {
      send.disabled = false;
    }
  });
}

async function runPlaceSearch(query) {
  const results = document.getElementById("place-results");
  const note = document.getElementById("place-note");
  if (!results) return;
  const seq = ++placeSearchSeq;
  const local = searchLocalRecords(query);
  let html = local.length ? `<p class="place-group">この地図の記録</p>${local.map(placeHitHtml).join("")}` : "";
  results.innerHTML = html + `<p class="place-group">地名をさがしています…</p>`;
  let places = [];
  let failed = "";
  try {
    places = await searchPlaceNames(query);
  } catch (error) {
    failed = error?.message || "接続エラー";
  }
  if (seq !== placeSearchSeq) return;   // もっと新しい入力がある
  html += places.length
    ? `<p class="place-group">地名・施設（国土地理院）</p>${places.map(placeHitHtml).join("")}`
    : `<p class="place-group">${failed ? `地名をさがせませんでした（${escapeHtml(failed)}）` : "地名は見つかりませんでした"}</p>`;
  html += `<button type="button" class="place-more" id="place-more" data-place-query="${escapeAttribute(query)}">🔎 お店・目印の名前でさらに探す（OpenStreetMap）</button>`;
  results.innerHTML = html;
  if (note) note.textContent = `「${query}」の結果です。押すとその場所へ地図が動きます。`;
  // 地名が1件も無いときは、そのまま OpenStreetMap まで探す（押させる手間を省く）
  if (!places.length && !failed) runOsmSearch(query);
}

function initPlaceSearch() {
  const panel = document.getElementById("place-panel");
  const chip = document.getElementById("legend-place");
  const input = document.getElementById("place-search-input");
  const results = document.getElementById("place-results");
  if (!panel || !chip || !input || !results) return;

  const close = () => { panel.hidden = true; chip.setAttribute("aria-pressed", "false"); };
  chip.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    chip.setAttribute("aria-pressed", panel.hidden ? "false" : "true");
    document.getElementById("color-guide")?.setAttribute("hidden", "");
    if (!panel.hidden) input.focus();
  });
  document.addEventListener("click", event => {
    if (panel.hidden) return;
    if (event.target.closest("#place-panel") || event.target.closest("#legend-place")) return;
    close();
  });
  input.addEventListener("input", () => {
    const query = input.value.trim();
    window.clearTimeout(placeSearchTimer);
    if (query.length < 2) { results.innerHTML = ""; placeSearchSeq += 1; return; }
    placeSearchTimer = window.setTimeout(() => runPlaceSearch(query), 320);
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    results.querySelector(".place-hit")?.click();
  });
  results.addEventListener("click", event => {
    const more = event.target.closest("#place-more");
    if (more) {
      runOsmSearch(String(more.dataset.placeQuery || input.value.trim()));
      return;
    }
    const button = event.target.closest(".place-hit");
    if (!button) return;
    const roadId = button.dataset.placeRoad;
    if (roadId) {
      focusPassedRoad(roadId);
    } else {
      jumpToPlace(Number(button.dataset.placeLat), Number(button.dataset.placeLon), button.dataset.placeLabel || "");
    }
    close();
  });
}

function initRecordRange() {
  const panel = document.getElementById("range-panel");
  const chip = document.getElementById("legend-range");
  if (!panel || !chip) return;
  chip.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      const now = Date.now();
      const fromInput = document.getElementById("range-from");
      const toInput = document.getElementById("range-to");
      if (!fromInput.value) fromInput.value = toLocalInputValue(now - 6 * 3600 * 1000);
      if (!toInput.value) toInput.value = toLocalInputValue(now);
    }
  });
  panel.addEventListener("click", event => {
    const preset = event.target.closest("[data-range]")?.dataset.range;
    if (!preset) return;
    const now = Date.now();
    if (preset === "all") applyRecordRange(null, null, "");
    else if (preset === "today") {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      applyRecordRange(start.getTime(), null, "今日");
    } else {
      const hours = Number(preset);
      applyRecordRange(now - hours * 3600 * 1000, null, `直近${hours}時間`);
    }
    panel.hidden = true;
  });
  document.getElementById("range-apply")?.addEventListener("click", () => {
    const from = document.getElementById("range-from").value;
    const to = document.getElementById("range-to").value;
    const fromMs = from ? Date.parse(from) : null;
    const toMs = to ? Date.parse(to) : null;
    if (fromMs !== null && toMs !== null && fromMs > toMs) {
      document.getElementById("range-note").textContent = "「から」が「まで」より後になっています。";
      return;
    }
    if (fromMs === null && toMs === null) { applyRecordRange(null, null, ""); panel.hidden = true; return; }
    // ボタンの文字は短く（長いと凡例が3行目に回り込み、ほかの表示の裏に隠れる）。
    // 同じ日なら「9/21 7:11〜13:11」、日をまたぐなら「9/12〜9/21」。正確な期間はボタンの説明に入れる
    const day = ms => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}`; };
    const hm = ms => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
    const full = ms => formatDateTime(toDateTimeLocal(new Date(ms).toISOString())) || "";
    const label = fromMs !== null && toMs !== null
      ? (day(fromMs) === day(toMs) ? `${day(fromMs)} ${hm(fromMs)}〜${hm(toMs)}` : `${day(fromMs)}〜${day(toMs)}`)
      : fromMs !== null ? `${day(fromMs)} ${hm(fromMs)}から` : `${day(toMs)} ${hm(toMs)}まで`;
    const fullLabel = fromMs !== null && toMs !== null ? `${full(fromMs)}〜${full(toMs)}`
      : fromMs !== null ? `${full(fromMs)}から` : `${full(toMs)}まで`;
    document.getElementById("range-note").textContent = "";
    applyRecordRange(fromMs, toMs, label);
    document.getElementById("legend-range")?.setAttribute("title", `期間：${fullLabel}（押して変更）`);
    panel.hidden = true;
  });
  document.getElementById("range-clear")?.addEventListener("click", () => {
    document.getElementById("range-from").value = "";
    document.getElementById("range-to").value = "";
    document.getElementById("range-note").textContent = "";
    applyRecordRange(null, null, "");
    panel.hidden = true;
  });
  document.addEventListener("click", event => {
    if (panel.hidden) return;
    if (event.target.closest("#range-panel") || event.target.closest("#legend-range")) return;
    panel.hidden = true;
  });
}

// データは持ったまま、絞り込みだけを描き直す（取得し直さない）
// 凡例の「通れた道」「通れない道」で種類ごとに出し入れする（2026-09-22。以前は1つのボタンで両方が消え、
// 青いボタンで赤い線まで消えて分かりにくかった）
var passedKindFilter = { passed: true, blocked: true }; // var：初期化の早い段階（syncMapLegend）から参照されても止まらないように
function passedRoadKindOf(road) {
  return road.kind === "blocked" ? "blocked" : "passed";
}

// 線を直している記録の id（その間は元の線を描かない）。var なのは、ファイルの前の方から呼ばれても止まらないように
var passedRoadHiddenWhileEditing = null;
function renderPassedRoadsLayer() {
  passedRoadsLayer.clearLayers();
  passedRoadShapes.clear();
  // 古い（薄い）線を先に描き、新しい（濃い）線を上に重ねる
  passedRoadsData.slice().reverse().forEach(road => {
    if (passedRoadHiddenWhileEditing !== null && String(road.id) === passedRoadHiddenWhileEditing) return;
    if (!passesWhenFilter(road.endedAt)) return;
    if (!passedKindFilter[passedRoadKindOf(road)]) return;
    if (!passesRainFilter(road)) return;
    const shape = passedRoadShape(road).addTo(passedRoadsLayer);
    passedRoadShapes.set(road.id, shape);
  });
}

async function ensurePassedRoadsLayer(force) {
  if (passedRoadsLoaded && !force) return;
  passedRoadsLoaded = true;
  const endpoint = String(APP_CONFIG.passedRoadsEndpoint || "").trim();
  if (!endpoint) { setPassedRoadsStatus("配信先が設定されていません", true); return; }
  setPassedRoadsStatus("読み込み中");
  try {
    // 一般向けの配信は Vercel 側で15秒保存される（2026-09-22）。記録・修正の直後（force）は保存を飛ばして最新を取る
    const url = force ? `${endpoint}${endpoint.includes("?") ? "&" : "?"}t=${Date.now()}` : endpoint;
    const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const roads = (payload.roads || []).filter(road => Array.isArray(road.path) && road.path.length >= 1);
    passedRoadsData = roads;
    passedEventStart = payload.eventStart || null;
    document.querySelectorAll("[data-event-start-label]").forEach(node => { node.textContent = eventStartLabel() || "設定なし"; });
    renderPassedRoadsLayer();
    renderPassedRoadsList();
    syncOwnEditablePassedRoads();   // 「✏ この記録を直す」を出す記録をサーバーに聞き直す（待たない）
    syncRainSlider();   // 雨量スライダーの範囲を、読み込んだ記録の最大雨量に合わせる（2026-10-25）
    applyRainNow();     // いまの雨量に連動中なら、読み込んだ記録で描き直す（2026-11-10。連動していなければ何もしない）
    const recent = roads.filter(road => passedRoadTier(road.endedAt).maxHours !== Infinity).length;
    const blocked = roads.filter(road => road.kind === "blocked").length;
    setPassedRoadsStatus(`通れた ${roads.length - blocked}件・通れない ${blocked}件（6時間以内 ${recent}件）・ ${formatDateTime(toDateTimeLocal(payload.generatedAt)) || ""}時点`);
  } catch (error) {
    passedRoadsLoaded = false;
    setPassedRoadsStatus(`取得できません（${error?.message || "接続エラー"}）`, true);
  }
}

// 記録ボタン。1回目で watchPosition を開始し、2回目で送信する。
// 精度の悪い点（50m超）と、前の点から5m未満しか動いていない点は捨てる。
// 測位が途切れたら（前の点から60秒超・300m超）区間を分け、停止時に区間ごとの記録として1回で送る（2026-09-26・案B）。
// 端末のスリープやトンネルのあとの1点を直線でつなぐと、道ではない場所に線が引かれるため
const GPS_GAP_SEC = 60;
const GPS_GAP_M = 300;
const passedRoadRecorder = { watchId: null, points: [], startedAt: null, line: null, segments: [], segStartedAt: null, lastFixAt: 0, dropped: 0 };

// いま溜めている点を1区間として確定する（3点・50m以上のものだけ残す）
function closeGpsSegment() {
  const rec = passedRoadRecorder;
  const points = rec.points;
  if (points.length >= 3 && passedRoadPathLengthM(points) >= 50) {
    rec.segments.push({ path: points, startedAt: rec.segStartedAt || rec.startedAt, endedAt: new Date(rec.lastFixAt || Date.now()).toISOString() });
  } else if (points.length) {
    rec.dropped += 1;
  }
  rec.points = [];
  rec.segStartedAt = null;
}

// 📵 位置情報が拒否されたときの案内。Webページから端末の設定画面は開けない（iOS・Android ともAPIが無い）ので、
// 機種ごとの手順をその場に出し、GPS なしで記録できる「地図の長押し」へ誘導する。
function geoDeniedGuideHtml() {
  const ua = navigator.userAgent || "";
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  let steps;
  // iPhone の Chrome／Firefox／Edge／LINE は Safari と違い、サイトごとの許可ではなく iOS の「アプリの位置情報」で決まる
  const iosApp = /CriOS/.test(ua) ? "Chrome" : /FxiOS/.test(ua) ? "Firefox" : /EdgiOS/.test(ua) ? "Edge" : /Line\//.test(ua) ? "LINE" : "";
  if (isIOS && iosApp) {
    steps = [
      `iPhone の「設定」→「アプリ」→「${iosApp}」→「位置情報」を「このAppの使用中」（または「確認」）にする（iOS 17 以前は「設定」を下にスクロールして「${iosApp}」）`,
      "「設定」→「プライバシーとセキュリティ」→「位置情報サービス」が ON になっているか確認する",
      `${iosApp} に戻ってページを読み直し、もう一度ボタンを押す（許可の確認が出たら「許可」）`
    ].concat(iosApp === "LINE" ? ["LINE の中では位置情報が使えないことがあります。右上の「…」や共有から Safari か Chrome で開き直してください"] : []);
  } else if (isIOS) {
    steps = [
      "Safari のアドレスバー左端のアイコン（「ぁあ」またはページメニュー）を押す →「Webサイトの設定」→「位置情報」を「許可」にして、ページを読み直す",
      "出てこないときは iPhone の「設定」→「アプリ」→「Safari」→「位置情報」を「確認」または「許可」にする（iOS 17 以前は「設定」→「Safari」）",
      "それでもダメなら「設定」→「プライバシーとセキュリティ」→「位置情報サービス」を ON にし、一覧の「Safari のWebサイト」を「このAppの使用中」にする",
      "LINE など他のアプリの中で開いている場合は、右上の「…」や共有から Safari で開き直す"
    ];
  } else if (isAndroid) {
    steps = [
      "Chrome のアドレスバー左端のアイコン（調整マーク または ⓘ）を押す →「権限」→「位置情報」を「許可」にして、ページを読み直す",
      "出てこないときは Chrome 右上の「⋮」→「設定」→「サイトの設定」→「位置情報」→「ブロック中」の一覧からこのサイトを選び「許可」にする",
      "それでもダメなら Android の「設定」→「位置情報」を ON にし、「アプリの権限」で Chrome の位置情報を許可する",
      "LINE など他のアプリの中で開いている場合は、右上の「⋮」から Chrome で開き直す"
    ];
  } else {
    steps = ["PC のブラウザは、アドレスバー左の🔒（サイト情報）から位置情報を「許可」にし、ページを読み直す"];
  }
  return `<div class="geo-denied-guide">
    <strong>📵 位置情報が許可されていません</strong>
    <p>このページから端末の設定画面を直接開くことはできません。次の手順で許可してから、もう一度ボタンを押してください。</p>
    <ol>${steps.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ol>
    <p>位置情報を許可しなくても、<strong>地図をタップして道をなぞる</strong>方法で記録できます。</p>
    <button type="button" class="geo-denied-map-btn" id="geo-denied-map-btn">地図をなぞって通れた道を記録する</button>
    <button type="button" class="geo-denied-close-btn" data-geo-guide-close>閉じる</button>
  </div>`;
}

function showGeoDeniedGuide(show) {
  [document.getElementById("passed-road-geo-guide"), document.getElementById("quick-geo-guide")].forEach(node => {
    if (!node) return;
    node.hidden = !show;
    node.innerHTML = show ? geoDeniedGuideHtml() : "";
  });
  if (show) {
    document.querySelectorAll("[data-geo-guide-close]").forEach(button => button.addEventListener("click", () => showGeoDeniedGuide(false)));
    document.querySelectorAll("#geo-denied-map-btn").forEach(button => button.addEventListener("click", () => {
      startCitizenRoadDrawing("passed");
    }));
  }
}

// 開いた時点で拒否済みなら、押す前から案内を出す（Permissions API がある端末だけ。無ければ押したときに分かる）
function checkGeoPermissionOnLoad() {
  if (!navigator.permissions?.query) return;
  navigator.permissions.query({ name: "geolocation" }).then(status => {
    const apply = () => {
      if (status.state === "denied") {
        showGeoDeniedGuide(true);
        setPassedRoadRecordStatus("位置情報が許可されていないため、GPSでの記録はできません（「通れない道を追加」から地図をなぞれば記録できます）。", "error");
      } else {
        showGeoDeniedGuide(false);
      }
    };
    apply();
    status.onchange = apply;
  }).catch(() => {});
}

function setPassedRoadRecordStatus(text, kind) {
  if (text) setQuickRecordOpen(true);
  [document.getElementById("passed-road-record-status"), document.getElementById("quick-record-status")].forEach(node => {
    if (!node) return;
    node.textContent = text;
    node.classList.toggle("is-error", kind === "error");
    node.classList.toggle("is-live", kind === "live");
  });
}

// 記録ボタンの見た目（左パネルとスマホの固定バーの両方）
function setPassedRoadButtons(recording, disabled) {
  const panelBtn = document.getElementById("passed-road-record-btn");
  if (panelBtn) {
    panelBtn.textContent = recording ? "⏹ 通り終わった（記録を送る）" : "📍 通れた道を記録する（GPS）";
    panelBtn.classList.toggle("is-recording", recording);
    panelBtn.disabled = Boolean(disabled);
  }
  const blockedBtn = document.getElementById("blocked-point-record-btn");
  if (blockedBtn) blockedBtn.disabled = Boolean(disabled);
}

function showMintsukuHint(show) {
  const node = document.getElementById("passed-road-mintsuku");
  if (node) node.hidden = !show;
}

// 通れる道のレイヤーを ON にする（記録の結果がすぐ見えるように）
function ensurePassedRoadsOverlayOn() {
  const overlayBox = document.querySelector('[data-overlay="passedRoads"]');
  if (overlayBox && !overlayBox.checked) { overlayBox.checked = true; toggleOverlay("passedRoads", true); }
}

// 🚫 ここは通れない：現在地を1点だけ送る（冠水で止まった場所でワンタップ）
let blockedPointBusy = false;
async function recordBlockedPoint() {
  if (blockedPointBusy) return;
  if (passedRoadRecorder.watchId !== null) {
    setPassedRoadRecordStatus("「通れた道」を記録中です。先に停止（送信）してください。", "error");
    return;
  }
  if (!navigator.geolocation) { setPassedRoadRecordStatus("この端末では位置情報が使えません。", "error"); return; }
  blockedPointBusy = true;
  setPassedRoadButtons(false, true);
  setPassedRoadRecordStatus("現在地を取得しています…", "live");
  try {
    const position = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }));
    const { latitude, longitude, accuracy } = position.coords;
    showGeoDeniedGuide(false);
    if (Number.isFinite(accuracy) && accuracy > 150) {
      throw new Error(`GPSの精度が低すぎます（±${Math.round(accuracy)}m）。空が見える場所で再度お試しください`);
    }
    const noteInput = document.getElementById("passed-road-note");
    const note = noteInput ? noteInput.value.trim().slice(0, 200) : "";
    if (!window.confirm(`いまいる場所（精度 ±${Math.round(accuracy || 0)}m）を「通れない地点」として地図に送ります。\n端末の匿名IDと位置だけが送られ、名前や電話番号は送られません。よろしいですか？`)) {
      setPassedRoadRecordStatus("送信をやめました。", "");
      return;
    }
    const now = new Date().toISOString();
    const result = await submitPassedRoadRecord({ kind: "blocked", source: "gps", path: [[latitude, longitude]], startedAt: now, endedAt: now, note });
    if (!result.ok) throw new Error(result.error);
    if (noteInput) noteInput.value = "";
    map.setView([latitude, longitude], Math.max(map.getZoom(), 16));
    setPassedRoadRecordStatus("送りました。地図に赤い×で表示されました。みんつく千葉冠水マップにも投稿すると県全体の地図にも残ります。", "");
    showMintsukuHint(true);
  } catch (error) {
    const messages = { 1: "位置情報が許可されていません（下の手順を見てください）", 2: "現在地を取得できません。", 3: "位置情報の取得がタイムアウトしました。" };
    if (error?.code === 1) showGeoDeniedGuide(true);
    setPassedRoadRecordStatus(`送れませんでした（${messages[error?.code] || error?.message || "接続エラー"}）`, "error");
  } finally {
    blockedPointBusy = false;
    setPassedRoadButtons(false, false);
  }
}

function passedRoadDistanceM([lat1, lon1], [lat2, lon2]) {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function passedRoadPathLengthM(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += passedRoadDistanceM(points[i - 1], points[i]);
  return total;
}

function startPassedRoadRecording() {
  if (!navigator.geolocation) {
    setPassedRoadRecordStatus("この端末では位置情報が使えません。", "error");
    return;
  }
  if (blockedPointBusy) return;
  showMintsukuHint(false);
  setUndoLink(null);
  passedRoadRecorder.points = [];
  passedRoadRecorder.segments = [];
  passedRoadRecorder.segStartedAt = null;
  passedRoadRecorder.lastFixAt = 0;
  passedRoadRecorder.dropped = 0;
  passedRoadRecorder.startedAt = new Date().toISOString();
  passedRoadRecorder.line = L.polyline([], { pane: "passedRoadsPane", renderer: passedRoadsRenderer, color: "#1565c0", weight: 5, opacity: 0.9, dashArray: "6 8" }).addTo(passedRoadDraftLayer);
  passedRoadDraftLayer.addTo(map);
  // 記録中は通れた道レイヤーも出して、赤（冠水）と見比べられるようにする
  ensurePassedRoadsOverlayOn();
  setPassedRoadButtons(true, false);
  setPassedRoadRecordStatus("GPSを待っています…（屋外で数秒かかります）", "live");
  passedRoadRecorder.watchId = navigator.geolocation.watchPosition(
    position => {
      const { latitude, longitude, accuracy } = position.coords;
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      showGeoDeniedGuide(false);
      if (Number.isFinite(accuracy) && accuracy > 50) {
        setPassedRoadRecordStatus(`記録中（GPS精度 ±${Math.round(accuracy)}m・精度が上がるのを待っています）`, "live");
        return;
      }
      const point = [latitude, longitude];
      const rec = passedRoadRecorder;
      const fixAt = Number.isFinite(position.timestamp) && position.timestamp > 0 ? position.timestamp : Date.now();
      const last = rec.points[rec.points.length - 1];
      if (last && passedRoadDistanceM(last, point) < 5) { rec.lastFixAt = fixAt; return; }
      // 前の点から時間か距離が空きすぎていたら、そこで区間を分ける（つないで直線にしない）
      let split = false;
      if (last && (fixAt - rec.lastFixAt > GPS_GAP_SEC * 1000 || passedRoadDistanceM(last, point) > GPS_GAP_M)) {
        closeGpsSegment();
        rec.line = L.polyline([], { pane: "passedRoadsPane", renderer: passedRoadsRenderer, color: "#1565c0", weight: 5, opacity: 0.9, dashArray: "6 8" }).addTo(passedRoadDraftLayer);
        split = true;
      }
      if (!rec.points.length) rec.segStartedAt = new Date(fixAt).toISOString();
      rec.points.push(point);
      rec.line.addLatLng(point);
      rec.lastFixAt = fixAt;
      const length = Math.round(passedRoadPathLengthM(rec.points) + rec.segments.reduce((sum, s) => sum + passedRoadPathLengthM(s.path), 0));
      const count = rec.points.length + rec.segments.reduce((sum, s) => sum + s.path.length, 0);
      const parts = rec.segments.length + 1;
      setPassedRoadRecordStatus(`記録中 ${count}点・約${length}m${parts > 1 ? `・${parts}区間` : ""}（もう一度押すと送ります）${split ? "　⚠ 測位が途切れたので、ここから別の区間として記録します" : ""}`, "live");
    },
    error => {
      const messages = { 1: "位置情報が許可されていません（下の手順を見てください）", 2: "現在地を取得できません。", 3: "位置情報の取得がタイムアウトしました。" };
      if (error.code === 1) { showGeoDeniedGuide(true); stopPassedRoadRecording(); }
      setPassedRoadRecordStatus(messages[error.code] || error.message || "位置情報エラー", "error");
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
  );
}

async function stopPassedRoadRecording() {
  const noteInput = document.getElementById("passed-road-note");
  if (passedRoadRecorder.watchId !== null) navigator.geolocation.clearWatch(passedRoadRecorder.watchId);
  passedRoadRecorder.watchId = null;
  setPassedRoadButtons(false, false);

  const rec = passedRoadRecorder;
  const livePoints = rec.points.length;
  const liveLengthM = passedRoadPathLengthM(rec.points);
  closeGpsSegment();   // 最後の区間を確定（途切れで分けた区間は segments に入っている）
  const segments = rec.segments;
  const lengthM = segments.reduce((sum, s) => sum + passedRoadPathLengthM(s.path), 0);
  const reset = () => { passedRoadDraftLayer.clearLayers(); rec.points = []; rec.segments = []; rec.segStartedAt = null; rec.line = null; };
  if (!segments.length) {
    reset();
    setPassedRoadRecordStatus(`記録が短すぎるため送りませんでした（${livePoints}点・約${Math.round(liveLengthM)}m。50m以上必要です）。`, "error");
    return;
  }
  const partsNote = segments.length > 1 ? `（測位が途切れたため${segments.length}本の線に分けて送ります）` : "";
  if (!window.confirm(`約${Math.round(lengthM)}m の軌跡を「通れた道」として地図に送ります${partsNote}。\n端末の匿名IDと軌跡だけが送られ、名前や電話番号は送られません。よろしいですか？`)) {
    reset();
    setPassedRoadRecordStatus("送信をやめました。", "");
    return;
  }
  setPassedRoadButtons(false, true);
  setPassedRoadRecordStatus("送信中…", "live");
  try {
    const note = noteInput ? noteInput.value.trim().slice(0, 200) : "";
    // 1区間なら従来どおり path で、2区間以上なら segments で1回で送る（1件ずつ送ると同じ端末の連投制限に当たるため）
    const result = await submitPassedRoadRecord(segments.length === 1
      ? { kind: "passed", source: "gps", path: segments[0].path, startedAt: segments[0].startedAt, endedAt: segments[0].endedAt, note }
      : { kind: "passed", source: "gps", segments, note });
    if (!result.ok) throw new Error(result.error);
    const records = Array.isArray(result.payload.records) ? result.payload.records : [];
    records.forEach(r => { if (r && r.id) rememberOwnPassedRoad(String(r.id), r.createdAt || new Date().toISOString()); });
    const skippedN = Array.isArray(result.payload.skipped) ? result.payload.skipped.length : 0;
    reset();
    if (noteInput) noteInput.value = "";
    const sentN = records.length || 1;
    setPassedRoadRecordStatus(`送りました（約${Math.round(lengthM)}m${sentN > 1 ? `・${sentN}本の線` : ""}）。地図の青い線に反映されました。`
      + (skippedN || rec.dropped ? `　短すぎた${skippedN + rec.dropped}区間（途切れの前後の数点）は送っていません。` : ""), "");
  } catch (error) {
    reset();
    setPassedRoadRecordStatus(`送れませんでした（${error?.message || "接続エラー"}）`, "error");
  } finally {
    setPassedRoadButtons(false, false);
  }
}

// ⚙ 運営用：上部の運営・検証向けボタン（登録・CSV・GeoJSON・管理記録・印刷・状態チップ）は既定で隠す。
// ふだんの利用者に必要なのは「使い方」「公式情報」だけ。開閉は端末に記憶し、?ops=1 でも開く。
const OPERATOR_TOOLS_KEY = "cbi-disaster-operator-tools-open-v1";
function initOperatorTools() {
  const toggle = document.getElementById("operator-tools-toggle");
  const box = document.getElementById("operator-tools");
  if (!toggle || !box) return;
  const apply = open => {
    box.hidden = !open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    toggle.classList.toggle("is-open", open);
    toggle.textContent = open ? "⚙ 運営用を閉じる" : "⚙ 運営用";
  };
  let open = false;
  try { open = localStorage.getItem(OPERATOR_TOOLS_KEY) === "1"; } catch {}
  if (new URLSearchParams(location.search).get("ops") === "1") open = true;
  apply(open);
  toggle.addEventListener("click", () => {
    open = box.hidden;
    apply(open);
    try { localStorage.setItem(OPERATOR_TOOLS_KEY, open ? "1" : "0"); } catch {}
  });
}

function initPassedRoadRecorder() {
  const togglePassed = () => {
    if (passedRoadRecorder.watchId !== null) stopPassedRoadRecording();
    else startPassedRoadRecording();
  };
  document.getElementById("passed-road-record-btn")?.addEventListener("click", togglePassed);
  document.getElementById("quick-passed-btn")?.addEventListener("click", () => startCitizenRoadDrawing("passed"));
  document.getElementById("blocked-point-record-btn")?.addEventListener("click", recordBlockedPoint);
  document.getElementById("quick-blocked-btn")?.addEventListener("click", () => startCitizenRoadDrawing("blocked"));
  document.getElementById("quick-profile-btn")?.addEventListener("click", () => startCitizenRoadDrawing("profile"));
  document.querySelectorAll("[data-draw-citizen-road]").forEach(button => button.addEventListener("click", () => startCitizenRoadDrawing(button.dataset.drawCitizenRoad)));
  document.getElementById("citizen-road-back").addEventListener("click", () => {
    if (citizenRoadDraft.busy) return;
    citizenRoadDraft.points.pop();
    drawCitizenRoadPreview();
    citizenRoadMessage("1点戻しました。道に沿ってタップして続けてください。");
  });
  document.getElementById("citizen-road-cancel").addEventListener("click", closeCitizenRoadDrawing);
  document.getElementById("citizen-road-finish").addEventListener("click", finishCitizenRoadDrawing);
  document.getElementById("citizen-road-when")?.addEventListener("change", () => syncCitizenRoadWhen());
  L.DomEvent.disableClickPropagation(document.getElementById("citizen-road-editor"));
  L.DomEvent.disableScrollPropagation(document.getElementById("citizen-road-editor"));
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && citizenRoadDraft.active) closeCitizenRoadDrawing();
  });
  document.getElementById("passed-roads-sort")?.addEventListener("change", renderPassedRoadsList);
  document.getElementById("passed-roads-filter")?.addEventListener("change", renderPassedRoadsList);
  document.getElementById("passed-roads-list")?.addEventListener("click", event => {
    const undo = event.target.closest("[data-undo-id]");
    if (undo) { undoPassedRoad(undo.dataset.undoId); return; }
    const button = event.target.closest("[data-passed-road]");
    if (button) focusPassedRoad(button.dataset.passedRoad);
  });
  document.addEventListener("click", event => {
    const undo = event.target.closest("#passed-road-undo [data-undo-id], #quick-undo [data-undo-id]");
    if (undo) { setUndoLink(null); undoPassedRoad(undo.dataset.undoId); }
  });
  document.getElementById("quick-record-toggle")?.addEventListener("click", () => setQuickRecordOpen(true, true));
  document.getElementById("quick-record-close")?.addEventListener("click", () => setQuickRecordOpen(false, true));
  document.getElementById("quick-list-btn")?.addEventListener("click", () => {
    setQuickRecordOpen(false);
    ensurePassedRoadsOverlayOn();
    const group = document.getElementById("passed-roads-list-wrap")?.closest("details.layer-group");
    if (group) group.open = true;
    // 畳んでいるレイヤー欄も開いてから移動する（2026-10-11 事業主指示）
    expandRightSection(document.getElementById("passed-roads-list-wrap"));
    document.getElementById("passed-roads-list-wrap")?.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  // 長押し（スマホ）／右クリック（PC）は Leaflet の contextmenu イベントとして届く
  map.on("contextmenu", event => {
    if (citizenRoadDraft.active) return;
    if (event.originalEvent) event.originalEvent.preventDefault();
    openMapRecordPopup(event.latlng);
  });
}

// 警報・注意報カードのすぐ下に「直近の地震」を1行で出す。
// 地震情報は別カードにあるが、災害時に下までスクロールしないと気づけないため、
// 気象の警報と同じ視線の位置で分かるようにする（12時間以内の地震だけ）。
function renderQuakeBrief(latest, inzaiIntensity) {
  const node = document.getElementById("quake-brief");
  if (!node) return;
  const at = toDateTimeLocal(latest?.at);
  const happenedAt = at ? new Date(at).getTime() : NaN;
  if (!Number.isFinite(happenedAt) || Date.now() - happenedAt > 12 * 60 * 60 * 1000) {
    node.hidden = true;
    return;
  }
  const rank = intensityRank(inzaiIntensity || latest?.maxi);
  node.hidden = false;
  node.className = `quake-brief${rank >= 4 ? " is-strong" : ""}`;
  node.innerHTML = `
    <span class="quake-brief-label">直近の地震</span>
    <span class="quake-brief-body">${escapeHtml(formatDateTime(at))}　${escapeHtml(latest.anm || "震源地不明")}${latest.mag ? ` M${escapeHtml(String(latest.mag))}` : ""}
      ${inzaiIntensity
        ? `／<strong>印西市 震度${escapeHtml(intensityLabel(inzaiIntensity))}</strong>`
        : `／最大震度${escapeHtml(intensityLabel(latest.maxi))}（印西市の震度記録なし）`}</span>
  `;
}

async function refreshEarthquakeSummary(manual) {
  const node = document.getElementById("earthquake-summary-content");
  const endpoint = String(APP_CONFIG.earthquakeListEndpoint || "https://www.jma.go.jp/bosai/quake/data/list.json");
  if (manual) node.innerHTML = '<div class="detail-empty">最新情報を更新中です。</div>';
  try {
    const response = await fetch(`${endpoint}${endpoint.includes("?") ? "&" : "?"}_=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const items = await response.json();
    const reports = Array.isArray(items)
      ? items.filter(item => String(item.ttl || "").includes("震源・震度") && item.ift !== "取消")
      : [];
    const latest = reports[0];
    const inzai = reports.find(item => Array.isArray(item.int) && item.int.some(prefecture =>
      Array.isArray(prefecture.city) && prefecture.city.some(city => String(city.code) === "1223100")
    ));
    if (!latest) throw new Error("表示対象の地震情報がありません");
    const inzaiIntensity = inzai ? findCityIntensity(inzai, "1223100") : "";
    // 「直近の地震」の1行は最新の地震自身の印西市の震度（過去の別の地震の震度を付けない）
    renderQuakeBrief(latest, findCityIntensity(latest, "1223100"));

    // 地図用: 座標が取れた地震を新しい順に最大20件保持する。
    // 印西市に震度記録がある地震は、市内への影響が分かるよう優先して残す
    quakeJmaArchive = reports
      .map(item => {
        const position = parseJmaCoordinate(item.cod);
        if (!position) return null;
        return {
          at: item.at,
          name: item.anm || "",
          mag: item.mag || "",
          maxi: item.maxi || "",
          position,
          inzaiIntensity: findCityIntensity(item, "1223100") || "",
          json: item.json || "" // 詳細JSON（観測点ごとの震度と座標）の名前。震度1の範囲の実測に使う
        };
      })
      .filter(Boolean)
      // 同じ地震の発表が2回入ることがある（9/17 茨城県南部で確認）。発生時刻＋震源名で1件に（新しい発表を残す）
      .filter((e, i, arr) => arr.findIndex(o => o.at === e.at && o.name === e.name) === i);
    quakeEvents = quakeJmaArchive.slice(0, 20);
    mergeQuakeProvisional(); // 気象庁の詳細が載るまで、P2P の震源を仮に先頭へ置く
    applyQuakeBrowse(); // 過去の地震を遡って見ているときは、その地震のまま動かさない
    applyQuakeFlashDetail(reports);
    renderQuakeLayer();
    node.innerHTML = `
      <div class="earthquake-event">
        <strong>最新: ${escapeHtml(latest.anm || "震源地不明")} M${escapeHtml(latest.mag || "-")}</strong>
        <span>${escapeHtml(formatJmaDateTime(latest.at))} / 最大震度 <span class="intensity-value">${escapeHtml(latest.maxi || "-")}</span></span>
        ${inzai ? `<span>印西市の直近観測: ${escapeHtml(formatJmaDateTime(inzai.at))} / 震度 <span class="intensity-value">${escapeHtml(inzaiIntensity || "-")}</span></span>` : '<span>取得範囲内に印西市の震度記録はありません。</span>'}
        <a href="https://www.jma.go.jp/bosai/map.html#contents=earthquake_map" target="_blank" rel="noreferrer">気象庁の地震情報を確認</a>
      </div>
    `;
  } catch (error) {
    node.innerHTML = '<div class="detail-empty">地震情報を取得できません。気象庁の公式ページを確認してください。</div>';
    if (manual) appendSystemWorkLog("気象庁 地震情報", "blocked", `地震情報を取得できませんでした: ${error?.message || "不明なエラー"}`, "気象庁公式ページと配信URLを確認する");
  }
}

async function refreshWeatherWarnings(manual) {
  const node = document.getElementById("weather-warning-content");
  const panel = document.getElementById("weather-warning-panel");
  const button = document.getElementById("refresh-weather-warning-button");
  const endpoint = String(APP_CONFIG.weatherWarningEndpoint || "https://www.jma.go.jp/bosai/warning/data/r8/120000.json");
  if (manual) node.innerHTML = '<div class="weather-warning-loading">最新情報を更新中です。</div>';
  node.setAttribute("aria-busy", "true");
  button.disabled = true;
  try {
    const response = await fetch(`${endpoint}${endpoint.includes("?") ? "&" : "?"}_=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reports = await response.json();
    const summary = parseInzaiWeatherWarnings(reports);
    renderWeatherWarnings(node, panel, summary);
    weatherWarnState = { ok: true, active: summary.active, report: summary.reportDatetime, at: Date.now() };
    renderStatusStrip();   // 地図の上の状況の帯へ（全用途・2026-10-25）
  } catch (error) {
    weatherWarnState = { ok: false, active: [], report: "", at: Date.now() };
    renderStatusStrip();
    setWeatherWarningPanelState(panel, "error");
    node.innerHTML = `
      <div class="weather-warning-error">
        <strong>現在の発表状況を取得できません</strong>
        <span>「発表なし」ではありません。通信状況を確認し、気象庁の公式ページで確認してください。</span>
        ${weatherWarningOfficialLink("気象庁で警報・注意報を確認")}
      </div>
    `;
    if (manual) appendSystemWorkLog("印西市の警報・注意報", "blocked", `気象庁の警報・注意報を取得できませんでした: ${error?.message || "不明なエラー"}`, "通信状態と気象庁の現行配信URLを確認する");
  } finally {
    node.setAttribute("aria-busy", "false");
    button.disabled = false;
  }
}

function parseInzaiWeatherWarnings(payload) {
  if (!Array.isArray(payload)) throw new Error("現行の警報データ形式ではありません");
  const latestByCode = new Map();
  let latestLocalReport = null;
  let foundCity = false;

  payload.forEach(report => {
    const city = (report?.warning?.class20Items || []).find(item => String(item.areaCode) === INZAI_CITY_CODE);
    if (!city) return;
    foundCity = true;
    const reportTime = new Date(report.reportDatetime || 0);
    if (!Number.isNaN(reportTime.getTime()) && (!latestLocalReport || reportTime > new Date(latestLocalReport.reportDatetime))) {
      latestLocalReport = report;
    }
    (city.kinds || []).forEach(kind => {
      const code = String(kind.code || "").padStart(2, "0");
      if (!kind.code) return;
      const existing = latestByCode.get(code);
      if (!existing || reportTime > new Date(existing.reportDatetime || 0)) {
        const definition = weatherWarningDefinitions[code] || {
          name: `気象警報・注意報（コード${code}）`,
          element: "other",
          level: 20
        };
        latestByCode.set(code, { ...definition, code, status: String(kind.status || "発表"), reportDatetime: report.reportDatetime, headlineText: report.headlineText || "", publishingOffice: report.publishingOffice || "気象庁" });
      }
    });
  });

  if (!foundCity) throw new Error("印西市の発表区域が見つかりません");
  const active = Array.from(latestByCode.values())
    .filter(item => !/解除|発表警報・注意報はなし|発表なし/.test(item.status))
    .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, "ja"));
  return {
    active,
    reportDatetime: latestLocalReport?.reportDatetime || "",
    publishingOffice: latestLocalReport?.publishingOffice || "気象庁"
  };
}

function renderWeatherWarnings(node, panel, summary) {
  const checkedAt = formatJmaDateTime(new Date());
  const reportAt = summary.reportDatetime ? formatJmaDateTime(summary.reportDatetime) : "-";
  if (!summary.active.length) {
    setWeatherWarningPanelState(panel, "clear");
    node.innerHTML = `
      <div class="weather-warning-clear">
        <span class="weather-warning-state-mark" aria-hidden="true"></span>
        <div>
          <strong>発表中の警報・注意報はありません</strong>
          <span>印西市を対象にした気象庁情報を確認しました。</span>
        </div>
      </div>
      <div class="weather-warning-meta">情報元 ${escapeHtml(summary.publishingOffice)} / 最新発表 ${escapeHtml(reportAt)} / 取得確認 ${escapeHtml(checkedAt)}</div>
      <div class="weather-warning-note">河川ごとの氾濫情報と印西市の避難情報は別に発表されます。</div>
      ${weatherWarningOfficialLink("気象庁の印西市ページを確認")}
    `;
    weatherAlertLevelNow = 0;
    updateEvacCardNote();
    return;
  }

  const highestLevel = Math.max(...summary.active.map(item => item.level));
  const state = highestLevel >= 50 ? "emergency" : highestLevel >= 40 ? "danger" : highestLevel >= 30 ? "warning" : "advisory";
  const stateLabel = highestLevel >= 50 ? "特別警報" : highestLevel >= 40 ? "危険警報" : highestLevel >= 30 ? "警報" : "注意報";
  const alertLevel = Math.max(0, ...summary.active.filter(item => item.level === highestLevel).map(item => Number(item.alertLevel || 0)));
  const headline = summary.active.map(item => item.headlineText).find(Boolean) || "";
  const actions = Array.from(new Set(summary.active.map(item => weatherWarningActions[item.element]).filter(Boolean))).slice(0, 3);
  setWeatherWarningPanelState(panel, state);
  node.innerHTML = `
    <div class="weather-warning-alert-head">
      <span class="weather-warning-level">${escapeHtml(alertLevel ? `警戒レベル${alertLevel}相当` : stateLabel)}</span>
      <strong>印西市に${escapeHtml(stateLabel)}が発表中</strong>
    </div>
    <div class="weather-warning-items">
      ${summary.active.map(item => `
        <div class="weather-warning-item">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.status)}</span>
        </div>
      `).join("")}
    </div>
    ${headline ? `<p class="weather-warning-headline">${escapeHtml(headline)}</p>` : ""}
    ${actions.length ? `<div class="weather-warning-guidance"><strong>行動の目安</strong>${actions.map(action => `<span>${escapeHtml(action)}</span>`).join("")}</div>` : ""}
    <div class="weather-warning-meta">情報元 ${escapeHtml(summary.publishingOffice)} / 最新発表 ${escapeHtml(reportAt)} / 取得確認 ${escapeHtml(checkedAt)}</div>
    <div class="weather-warning-note">${alertLevel ? "警戒レベル相当情報は避難指示そのものではありません。" : "この表示は印西市の避難情報ではありません。"}印西市の避難情報も確認してください。</div>
    ${weatherWarningOfficialLink("気象庁で詳細・時系列を確認")}
  `;
  weatherAlertLevelNow = alertLevel;
  updateEvacCardNote();
}

function setWeatherWarningPanelState(panel, state) {
  panel.classList.remove("is-clear", "is-advisory", "is-warning", "is-danger", "is-emergency", "is-error");
  panel.classList.add(`is-${state}`);
}

function weatherWarningOfficialLink(label) {
  return `<a class="weather-warning-official-link" href="https://www.jma.go.jp/bosai/warning/#area_type=class20s&amp;area_code=1223100" target="_blank" rel="noreferrer">${escapeHtml(label)}</a>`;
}

function findCityIntensity(report, cityCode) {
  for (const prefecture of report.int || []) {
    const city = (prefecture.city || []).find(item => String(item.code) === cityCode);
    if (city) return String(city.maxi || "");
  }
  return "";
}

function formatJmaDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || "-");
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function formatJmaTime(value) {
  const text = String(value || "");
  if (!/^\d{14}$/.test(text)) return text;
  const date = new Date(Date.UTC(
    Number(text.slice(0, 4)),
    Number(text.slice(4, 6)) - 1,
    Number(text.slice(6, 8)),
    Number(text.slice(8, 10)),
    Number(text.slice(10, 12)),
    Number(text.slice(12, 14))
  ));
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

setInterval(() => {
  if (document.querySelector('[data-overlay="rainNowcast"]')?.checked) refreshRainNowcast(true);
}, 5 * 60 * 1000);
setInterval(() => {
  if (Object.keys(KIKIKURU_ELEMENTS).some(key => document.querySelector(`[data-overlay="${key}"]`)?.checked)) refreshKikikuru(false);
}, 5 * 60 * 1000);

setInterval(() => refreshEarthquakeSummary(false), 10 * 60 * 1000);

// P2P地震情報の発表通知で、すぐ地図に反映する（2026-10-16 事業主指示「P2P地震情報をトリガーにMAPにすぐ反映」）。
// 気象庁は発生の約3分後に「震源・震度」を出し、これまでは10分おきの確認で最大10分遅れて見えていた。
// P2P地震情報の WebSocket は発表の数秒後に知らせてくれるので、それをきっかけに気象庁の一覧を取り直す。
// 地図に出す値は今までどおり気象庁の一覧のもの（P2Pの本文は使わない）。P2Pは受信だけで、こちらからは何も送らない。
// 気象庁の一覧に載るのが少し遅れることがあるので、新しい地震が載るまで数回取り直す。切れたら再接続する。
// 10分おきの確認は、接続できないときの予備としてそのまま残す。
var quakePushSocket = null;
var quakePushRetry = 0;
var quakePushTimers = [];
const QUAKE_PUSH_RETRY_SEC = [2, 10, 25, 50, 90];

function quakePushLanded(hintTime, beforeKey) {
  const key = quakeEvents[0] ? `${quakeEvents[0].at}|${quakeEvents[0].name}` : "";
  if (hintTime) {
    // P2P の発生時刻は「2026/10/16 00:13:00」（日本時間）
    const t = Date.parse(String(hintTime).replace(/\//g, "-").replace(" ", "T").slice(0, 19) + "+09:00");
    if (Number.isFinite(t)) return quakeJmaArchive.some(e => Math.abs(Date.parse(e.at) - t) < 90 * 1000);
  }
  return key !== beforeKey;
}

function refreshQuakeAfterPush(hintTime) {
  quakePushTimers.forEach(clearTimeout);
  quakePushTimers = [];
  const beforeKey = quakeEvents[0] ? `${quakeEvents[0].at}|${quakeEvents[0].name}` : "";
  QUAKE_PUSH_RETRY_SEC.forEach((sec, index) => {
    quakePushTimers.push(setTimeout(async () => {
      // 先の取り直しで載っていたら、残りは取りやめる（同じ地震の輪を何度も描き直さない）
      if (index > 0 && quakePushLanded(hintTime, beforeKey)) return;
      await refreshEarthquakeSummary(false);
    }, sec * 1000));
  });
}

function startQuakePushWatch(url) {
  const endpoint = String(url || APP_CONFIG.p2pQuakeWsEndpoint || "").trim();
  if (!endpoint || typeof WebSocket !== "function") return;
  if (quakePushSocket && quakePushSocket.readyState <= 1) return; // 接続中・接続済みなら二重に繋がない
  let socket;
  try { socket = new WebSocket(endpoint); } catch { return; }
  quakePushSocket = socket;
  socket.addEventListener("open", () => { quakePushRetry = 0; });
  socket.addEventListener("message", event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    // 551＝地震情報。震度速報（ScalePrompt）・震源に関する情報（Destination）・詳細（DetailScale）を帯と仮の震源に使う。
    // 気象庁の一覧は「震源・震度情報」だけを地図に使うので、取り直しは震度速報では行わない（2026-10-29 に震度速報も帯へ）
    if (message?.code !== 551) return;
    handleQuakeP2P(message);
    if (message?.issue?.type === "ScalePrompt") return;
    refreshQuakeAfterPush(message?.earthquake?.time);
  });
  socket.addEventListener("close", () => {
    if (quakePushSocket !== socket) return;
    quakePushSocket = null;
    setTimeout(() => startQuakePushWatch(endpoint), Math.min(60000, 5000 * 2 ** Math.min(quakePushRetry++, 4)));
  });
  socket.addEventListener("error", () => { try { socket.close(); } catch { /* 閉じられなければ放置 */ } });
}
// スマホで画面を閉じていた間に接続が切れる・通知を取りこぼすので、戻ってきたとき1回取り直して、切れていれば繋ぎ直す
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  refreshEarthquakeSummary(false);
  catchUpQuakeFlash();
  if (!quakePushSocket || quakePushSocket.readyState > 1) startQuakePushWatch();
});
startQuakePushWatch();
catchUpQuakeFlash(); // WebSocket は接続に約20秒かかる。開く前の30分に起きた地震は履歴から先に拾う

setInterval(() => refreshAmedas(false), 5 * 60 * 1000);
cidaoPollInterval(() => refreshRiverLevel(false), 5 * 60 * 1000);
cidaoPollInterval(refreshEvacAlert, 5 * 60 * 1000);
setInterval(() => {
  if (document.querySelector('[data-overlay="rainForecast"]')?.checked) refreshRainForecast(false);
}, 10 * 60 * 1000);
setInterval(() => refreshWeatherWarnings(false), 5 * 60 * 1000);

function initBoundary() {
  fetch("https://geoshape.ex.nii.ac.jp/jma/resource/AreaInformationCity_risk/20241025/1223100.geojson")
    .then(response => {
      if (!response.ok) throw new Error("Boundary fetch failed");
      return response.json();
    })
    .then(data => {
      boundaryLayer.addData(data);
      buildCityMask(data);
      // 境界が届く前に「印西市の外を伏せる」を押されていた場合はここで描き直す
      const cityMaskBox = document.querySelector('[data-overlay="maskCity"]');
      if (cityMaskBox?.checked) maskCityGroup.addTo(map);
      fitToInzai();
      document.getElementById("map-status").textContent = `公開レイヤー接続済み・確認日 ${SOURCE_CHECKED_AT}`;
    })
    .catch(() => {
      document.getElementById("map-status").textContent = "境界データを取得できませんでした。背景地図と手元データで表示しています。";
    });
}

// 開いたときに印西市が画面へちょうど収まるようにする（2026-09-21 中司さんの指示）。
// 市境が届いてから1回だけ動かす。利用者が地図を動かしたあと（moveend が起きたあと）は
// 勝手に戻さない。URL で場所を指定して開いた場合も動かさない。
var inzaiFitDone = false;
var userMovedMap = false;
var fittingInzai = false; // 自分で合わせた移動を「利用者が動かした」と数えないため
map.on("movestart", () => { if (inzaiFitDone && !fittingInzai) userMovedMap = true; });
// 地図の上に重なる凡例・警告帯と、下の記録バーの高さを実測する
function inzaiFitPadding() {
  const mapRect = map.getContainer().getBoundingClientRect();
  let top = 12;
  ["map-legend", "river-alert"].forEach(id => {
    const node = document.getElementById(id);
    if (!node || node.hidden || !node.offsetParent) return;
    const rect = node.getBoundingClientRect();
    if (rect.height && rect.bottom > mapRect.top && rect.top < mapRect.bottom) top = Math.max(top, rect.bottom - mapRect.top + 8);
  });
  let bottom = 92;
  const bar = document.getElementById("quick-record-bar");
  if (bar && !bar.hidden && bar.getClientRects().length) { // スマホでは fixed なので offsetParent は null になる
    const rect = bar.getBoundingClientRect();
    if (rect.height && rect.top < mapRect.bottom && rect.bottom > mapRect.top) bottom = Math.max(12, mapRect.bottom - rect.top + 8);
  }
  return { top, bottom };
}
// 警告帯が出た・消えたときも、利用者がまだ地図を動かしていなければ合わせ直す（force）
function fitToInzai(force = false) {
  if (userMovedMap || (inzaiFitDone && !force)) return;
  const params = new URLSearchParams(location.search);
  if (params.has("lat") || params.has("lon") || params.has("zoom")) { inzaiFitDone = true; userMovedMap = true; return; }
  const bounds = boundaryLayer.getBounds?.();
  if (!bounds || !bounds.isValid()) return;
  inzaiFitDone = true;
  const pad = inzaiFitPadding();
  // 上下の余白をそろえる（2026-09-24 中司さんの指摘「開くと茨城県が映る」）。
  // 上だけ帯の分を空けると、その分だけ市が下へ押し下げられ、画面の中心が北（利根川の向こう）へ寄っていた。
  fittingInzai = true;
  // 合わせる直前に枠の大きさを測り直す（古い大きさのまま合わせると中心がずれる）
  map.invalidateSize({ animate: false, pan: false });
  // 余白は地図の高さの3割まで。帯や記録バーの位置から測るので、枠が縦に長い・短いときに余白が枠より
  // 大きくなると、Leaflet が最大まで拡大して市が画面に入らなくなる（2026-09-26 再現で確認）
  const vertical = Math.min(Math.max(pad.top, pad.bottom), Math.floor(map.getSize().y * 0.3));
  map.fitBounds(bounds,{ paddingTopLeft: [12, vertical], paddingBottomRight: [12, vertical], animate: false });
  fittingInzai = false;
}

// 地図の枠の大きさが、開いたあとに変わったとき（2026-09-26 事業主指摘「全画面だと中心に来るが、それ以外だと茨城県になる」）。
// Leaflet は窓の大きさの変化しか見ていないので、画面の組み立て（帯・左の一覧・凡例の高さ）で地図の枠だけが
// 変わると、古い大きさのまま左上を基準に描かれ、中心が北西（利根川の向こう）へずれていた。
// 枠の大きさを見張って測り直し、利用者がまだ地図を動かしていなければ印西市へ合わせ直す。
// 見張りは裏に隠れたタブでは動かないので、開いてから1秒後・3秒後にも1回ずつ確かめる。
// ⚠ 比べる相手は「前回見た枠の大きさ」。Leaflet が覚えている大きさ（map.getSize）と比べると、
// scheduleMapResize() が先に大きさだけ覚え直させた場合に「食い違いなし」となり、合わせ直しが走らなかった
// （2026-09-26 事業主の画面で、開くと印西市の約43km北＝茨城県が出たまま。合わせた瞬間は枠が縦に長かったとみられる）。
let lastMapBoxSize = "";
function syncMapBoxSize() {
  const el = map.getContainer();
  if (!el.clientWidth || !el.clientHeight) return;
  const size = `${el.clientWidth}x${el.clientHeight}`;
  if (size === lastMapBoxSize) return;
  lastMapBoxSize = size;
  fittingInzai = true;
  map.invalidateSize({ animate: false, pan: false });
  fittingInzai = false;
  if (inzaiFitDone && !userMovedMap) fitToInzai(true);
}
if (typeof ResizeObserver === "function") new ResizeObserver(syncMapBoxSize).observe(map.getContainer());
setTimeout(syncMapBoxSize, 1000);
setTimeout(syncMapBoxSize, 3000);

function renderRoadFloodSites() {
  roadFloodLayer.clearLayers();
  roadFloodSites.forEach(site => {
    const marker = L.marker([site.lat, site.lng], {
      icon: L.divIcon({
        className: "",
        html: `<div class="risk-point${site.precise ? "" : " is-approx"}" aria-hidden="true"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11]
      })
    });
    marker.bindPopup(`
      <div class="popup-title">🚇 冠水に注意するアンダーパス等 No.${site.no}</div>
      <div class="reference-warning">いま冠水しているという意味ではありません</div>
      ${UNDERPASS_WARNING_HTML}
      <div>${escapeHtml(site.city)}　${escapeHtml(site.name)}</div>
      <div class="detail-meta">${escapeHtml(site.roadType)}　${escapeHtml(site.route)}<br>位置：${escapeHtml(site.accuracy)}</div>
      <a href="${escapeAttribute(ROAD_FLOOD_SOURCE_URL)}" target="_blank" rel="noreferrer">出典：千葉国道事務所「道路冠水注意箇所マップ」（令和8年6月30日更新）</a>
    `);
    roadFloodLayer.addLayer(marker);
  });
}

function renderAll() {
  renderDateScope();
  renderRecords();
  renderList();
  renderSummary();
  renderPhotoQueue();
  renderLocationQueue();
  renderDetail();
  renderSearchLog();
}

function renderDateScope() {
  const target = getFormValue("incident-date");
  const showAll = document.getElementById("show-all-dates").checked;
  document.getElementById("date-scope-label").textContent = showAll
    ? "過去記録を含めて表示中"
    : `${target ? target.replace(/-/g, "/") : "対象日"} の記録だけ表示中`;
}

function renderRecords() {
  recordLayer.clearLayers();
  getFilteredRecords().forEach(record => {
    const roadGeometry = getDisplayRoadGeometry(record);
    const displayCoordinates = getDisplayCoordinates(record) || roadGeometryCenter(roadGeometry);
    const locationStatus = getLocationStatus(record);
    if (!displayCoordinates || (locationStatus !== "pinned" && locationStatus !== "identified")) return;
    const isCandidatePin = locationStatus === "identified";   // 本文の地名から仮に置いた（運営の確認待ち）
    const alignment = deriveAlignment(record);
    const passability = getPassability(record);
    const platform = getRecordPlatform(record);
    const hasSourceUrl = isHttpUrl(record.sourceUrl);
    const hasSnsPost = record.sourceType === "sns" && isHttpUrl(record.sourceUrl);
    const popupPhoto = getPopupPhoto(record);
    const popupContent = `
      <div class="popup-title">${escapeHtml(record.title)}</div>
      ${isCandidatePin ? `<div class="popup-contact-note">📍 本文の地名「${escapeHtml(record.locationName || "")}」から仮に置いた場所です（未確認）。一覧の「場所候補を地図で確認してピン」で確定できます。</div>` : ""}
      ${popupPhoto ? `<div class="popup-photo-wrap ${popupPhoto.blurred ? "is-blurred" : ""}"><img src="${escapeAttribute(popupPhoto.src)}" alt="登録されたSNS投稿の証跡写真" loading="lazy" referrerpolicy="no-referrer"></div>` : ""}
      <div>${escapeHtml(categoryLabels[record.category] || record.category)} / ${escapeHtml(statusLabels[record.status] || record.status)}</div>
      <div class="detail-meta">情報源: ${escapeHtml(sourceLabels[record.sourceType] || record.sourceType)}</div>
      ${platform ? `<div class="detail-meta">情報元: ${escapeHtml(platformLabels[platform] || platform)}</div>` : ""}
      ${passability !== "none" ? `<div class="detail-meta">${escapeHtml(passabilityLabels[passability])} ・ ${escapeHtml(formatDateTime(record.passabilityCheckedAt || record.observedAt))}</div>` : ""}
      ${roadGeometry ? `<div class="detail-meta">道路区間 ${roadGeometry.length}点・${escapeHtml(formatRoadDistance(roadGeometry))} ・ ${escapeHtml(roadDirectionLabels[record.roadDirection] || roadDirectionLabels.unknown)}</div>` : ""}
      <div class="detail-meta">${escapeHtml(alignmentLabels[alignment])} ・ ${escapeHtml(photoLabels[record.photoStatus] || "")}</div>
      ${hasSnsPost ? `
        <div class="popup-source-actions">
          <a class="popup-source-link" href="${escapeAttribute(record.sourceUrl)}" target="_blank" rel="noopener noreferrer">元のSNS投稿を見る</a>
          ${PUBLIC_VIEW ? "" : `<button class="popup-question-button" type="button" data-popup-question-record="${escapeAttribute(record.id)}">質問文をコピーして投稿を開く</button>`}
        </div>
        ${PUBLIC_VIEW ? "" : '<div class="popup-contact-note">コメント送信はSNS画面で内容を確認してから行います。</div>'}
      ` : hasSourceUrl
        ? `<div class="popup-source-actions"><a class="popup-source-link" href="${escapeAttribute(record.sourceUrl)}" target="_blank" rel="noopener noreferrer">根拠情報を開く</a></div>`
        : '<div class="popup-contact-note">根拠URLが登録されていません。</div>'}
    `;

    if (roadGeometry) {
      const color = markerColor(record, alignment);
      const casing = L.polyline(roadGeometry, {
        color: "#ffffff",
        weight: 11,
        opacity: 0.92,
        interactive: false
      });
      const line = L.polyline(roadGeometry, {
        color,
        weight: 7,
        opacity: 0.96,
        lineCap: "round",
        lineJoin: "round",
        dashArray: passability === "passed" ? "10 8" : null
      });
      line.on("click", () => selectRecord(record.id, false, { preserveMap: true }));
      line.bindPopup(popupContent);
      line.on("popupopen", () => bindMarkerPopupActions(line, record));
      recordLayer.addLayer(casing);
      recordLayer.addLayer(line);
      return;
    }

    const isPointClosure = passability === "closed" || passability === "impassable";
    const marker = L.marker([displayCoordinates.lat, displayCoordinates.lng], {
      icon: L.divIcon({
        className: "",
        html: isPointClosure
          ? '<div class="closure-cross" aria-label="通行止め地点">×</div>'
          : `<div class="marker-pin${isCandidatePin ? " is-candidate" : ""}" style="background:${markerColor(record, alignment)}"><span></span></div>`,
        iconSize: [28, 28],
        iconAnchor: [14, isPointClosure ? 14 : 28]
      })
    });
    marker.on("click", () => selectRecord(record.id, false, { preserveMap: true }));
    marker.bindPopup(popupContent);
    marker.on("popupopen", () => bindMarkerPopupActions(marker, record));
    recordLayer.addLayer(marker);
  });
}

function bindMarkerPopupActions(marker, record) {
  const popupElement = marker.getPopup()?.getElement();
  const button = popupElement?.querySelector("[data-popup-question-record]");
  if (!button) return;
  button.addEventListener("click", () => beginLocationContactForRecord(record.id, "comment"), { once: true });
}

function getPopupPhoto(record) {
  if (!record) return null;
  const publicPhotoAllowed = record.photoPrivacy === "public" || record.photoPrivacy === "public-blurred";
  if (PUBLIC_VIEW && (!publicPhotoAllowed || record.category === "rescue_request")) return null;
  const evidenceImage = String(record.evidenceImage || "");
  const directPhotoUrl = String(record.photoUrl || "");
  const src = evidenceImage.startsWith("data:image/")
    ? evidenceImage
    : isDirectImageUrl(directPhotoUrl)
      ? directPhotoUrl
      : "";
  return src ? { src, blurred: PUBLIC_VIEW && record.photoPrivacy === "public-blurred" } : null;
}

function isDirectImageUrl(value) {
  if (!isHttpUrl(value)) return false;
  try {
    const pathname = new URL(value).pathname.toLowerCase();
    return /\.(?:avif|gif|jpe?g|png|webp)$/.test(pathname);
  } catch {
    return false;
  }
}

function renderList() {
  const list = document.getElementById("record-list");
  const filtered = getFilteredRecords();
  if (!filtered.length) {
    list.innerHTML = '<div class="detail-empty">対象日に一致する登録地点はありません。対象日または「過去記録も表示」を確認してください。</div>';
    return;
  }
  list.innerHTML = filtered
    .sort((a, b) => String(b.observedAt || "").localeCompare(String(a.observedAt || "")))
    .map(record => {
      const alignment = deriveAlignment(record);
      const passability = getPassability(record);
      const roadGeometry = getDisplayRoadGeometry(record);
      const platform = getRecordPlatform(record);
      const opensSnsPost = record.sourceType === "sns" && isHttpUrl(record.sourceUrl);
      const cardTag = opensSnsPost ? "a" : "article";
      const linkAttributes = opensSnsPost
        ? `href="${escapeAttribute(record.sourceUrl)}" target="_blank" rel="noopener noreferrer" title="元のSNS投稿を開く"`
        : "";
      return `
        <${cardTag} class="record-card ${opensSnsPost ? "has-source-link" : ""} ${record.id === selectedId ? "is-selected" : ""}" data-record-id="${record.id}" ${linkAttributes} style="border-left-color:${markerColor(record, alignment)}">
          <h3>${escapeHtml(record.title)}</h3>
          <div class="record-meta">
            <span class="badge ${badgeColor(record.status)}">${escapeHtml(statusLabels[record.status] || record.status)}</span>
            <span class="badge ${alignmentColor(alignment)}">${escapeHtml(alignmentLabels[alignment])}</span>
            ${platform ? `<span class="badge blue">${escapeHtml(platformLabels[platform] || platform)}</span>` : ""}
            ${passability !== "none" ? `<span class="badge ${passabilityBadgeColor(passability)}">${escapeHtml(passabilityLabels[passability])}</span>` : ""}
            ${roadGeometry ? `<span class="badge blue">道路区間 ${roadGeometry.length}点・${escapeHtml(formatRoadDistance(roadGeometry))}</span>` : ""}
            <span>${escapeHtml(categoryLabels[record.category] || record.category)}</span>
            <span>${escapeHtml(PUBLIC_VIEW && record.publicLocationPrecision !== "exact" ? (record.publicLocationPrecision === "approximate" ? "概略位置" : "位置非公開") : (record.locationName || "場所名なし"))}</span>
            <span class="badge ${getLocationStatus(record) === "pinned" ? "green" : "yellow"}">${escapeHtml(locationStatusDisplayLabel(record))}</span>
          </div>
        </${cardTag}>
      `;
    })
    .join("");
  list.querySelectorAll("[data-record-id]").forEach(card => {
    card.addEventListener("click", () => selectRecord(card.dataset.recordId, true));
  });
}

function renderSummary() {
  const filtered = getFilteredRecords();
  const outside = filtered.filter(record => deriveAlignment(record) === "unexpected").length;
  const needsPhoto = filtered.filter(record => record.photoStatus === "needs-photo" || record.photoStatus === "has-photo").length;
  const verified = filtered.filter(record => ["verified", "actioning", "resolved"].includes(record.status)).length;
  const official = filtered.filter(record => record.sourceType === "official" || record.sourceType === "staff").length;
  const locationPending = filtered.filter(record => getLocationStatus(record) !== "pinned").length;
  const blocked = filtered.filter(record => ["closed", "impassable"].includes(getPassability(record))).length;
  document.getElementById("summary-stats").innerHTML = `
    <div class="stat"><strong>${filtered.length}</strong><span>登録候補</span></div>
    <div class="stat"><strong>${verified}</strong><span>確認済・対応中</span></div>
    <div class="stat"><strong>${outside}</strong><span>想定外候補</span></div>
    <div class="stat"><strong>${needsPhoto}</strong><span>写真確認待ち</span></div>
    <div class="stat"><strong>${official}</strong><span>公式/職員根拠</span></div>
    <div class="stat"><strong>${locationPending}</strong><span>場所確認待ち</span></div>
    <div class="stat"><strong>${blocked}</strong><span>通行止め・不能</span></div>
    <div class="stat"><strong>${roadFloodSites.length}</strong><span>参考リスク箇所</span></div>
  `;
}

function renderPhotoQueue() {
  const queue = getFilteredRecords().filter(record => record.photoStatus !== "official-verified" && record.status !== "resolved");
  const node = document.getElementById("photo-queue");
  if (!queue.length) {
    node.innerHTML = '<div class="detail-empty">写真確認待ちはありません。</div>';
    return;
  }
  node.innerHTML = queue
    .map(record => `
      <article class="queue-item" data-record-id="${record.id}">
        <h3>${escapeHtml(record.title)}</h3>
        <div class="queue-meta">
          <span class="badge ${record.photoStatus === "needs-photo" ? "yellow" : "blue"}">${escapeHtml(photoLabels[record.photoStatus] || record.photoStatus)}</span>
          <span>${escapeHtml(record.locationName || "場所名なし")}</span>
          <span>${escapeHtml(record.assignedTo || "担当未設定")}</span>
        </div>
      </article>
    `)
    .join("");
  node.querySelectorAll("[data-record-id]").forEach(item => {
    item.addEventListener("click", () => selectRecord(item.dataset.recordId, true));
  });
}

function renderLocationQueue() {
  const queue = getFilteredRecords().filter(record => getLocationStatus(record) !== "pinned" && record.status !== "resolved");
  const node = document.getElementById("location-queue");
  if (!queue.length) {
    node.innerHTML = '<div class="detail-empty">場所確認待ちはありません。</div>';
    return;
  }
  node.innerHTML = queue.map(record => `
    <article class="queue-item" data-record-id="${record.id}">
      <h3>${escapeHtml(record.title)}</h3>
      <div class="queue-meta">
        <span class="badge yellow">${escapeHtml(locationStatusDisplayLabel(record))}</span>
        <span>${escapeHtml(record.evidenceOperator || record.assignedTo || "担当未設定")}</span>
      </div>
    </article>
  `).join("");
  node.querySelectorAll("[data-record-id]").forEach(item => {
    item.addEventListener("click", () => selectRecord(item.dataset.recordId, false));
  });
}

function renderDetail() {
  const detail = document.getElementById("detail-panel");
  const record = records.find(item => item.id === selectedId);
  if (!record || (PUBLIC_VIEW && record.publicationStatus !== "published")) {
    if (PUBLIC_VIEW && record) selectedId = null;
    detail.innerHTML = "地図または一覧から地点を選択してください。";
    return;
  }
  const alignment = deriveAlignment(record);
  const riskHits = getRiskHits(record);
  const locationStatus = getLocationStatus(record);
  const passability = getPassability(record);
  const platform = getRecordPlatform(record);
  const roadGeometry = getDisplayRoadGeometry(record);
  const displayCoordinates = getDisplayCoordinates(record) || roadGeometryCenter(roadGeometry);
  const publicApproximate = PUBLIC_VIEW && record.publicLocationPrecision === "approximate";
  const displayLocationName = publicApproximate ? "公開用の概略位置" : (record.locationName || "-");
  detail.innerHTML = `
    <div class="detail-title">
      <h3>${escapeHtml(record.title)}</h3>
      <div class="detail-meta">
        <span class="badge ${badgeColor(record.status)}">${escapeHtml(statusLabels[record.status] || record.status)}</span>
        <span class="badge ${alignmentColor(alignment)}">${escapeHtml(alignmentLabels[alignment])}</span>
        <span class="badge ${photoBadgeColor(record.photoStatus)}">${escapeHtml(photoLabels[record.photoStatus] || record.photoStatus)}</span>
        <span class="badge ${locationStatus === "pinned" ? "green" : "yellow"}">${escapeHtml(locationStatusDisplayLabel(record))}</span>
        ${passability !== "none" ? `<span class="badge ${passabilityBadgeColor(passability)}">${escapeHtml(passabilityLabels[passability])}</span>` : ""}
      </div>
    </div>
    <div class="detail-grid">
      <div class="detail-row"><span>分類</span><span>${escapeHtml(categoryLabels[record.category] || record.category)}</span></div>
      ${passability !== "none" ? `<div class="detail-row"><span>通行状況</span><span>${escapeHtml(passabilityLabels[passability])}</span></div>` : ""}
      ${passability !== "none" ? `<div class="detail-row"><span>対象</span><span>${escapeHtml(passabilityModeLabels[record.passabilityMode] || passabilityModeLabels.unknown)}</span></div>` : ""}
      ${passability !== "none" ? `<div class="detail-row"><span>最終確認</span><span>${escapeHtml(formatDateTime(record.passabilityCheckedAt || record.observedAt))}</span></div>` : ""}
      ${roadGeometry ? `<div class="detail-row"><span>道路区間</span><span>${roadGeometry.length}点・${escapeHtml(formatRoadDistance(roadGeometry))}</span></div>` : ""}
      ${roadGeometry ? `<div class="detail-row"><span>規制方向</span><span>${escapeHtml(roadDirectionLabels[record.roadDirection] || roadDirectionLabels.unknown)}</span></div>` : ""}
      <div class="detail-row"><span>場所</span><span>${escapeHtml(displayLocationName)}</span></div>
      <div class="detail-row"><span>座標</span><span>${displayCoordinates ? `${displayCoordinates.lat.toFixed(publicApproximate ? 3 : 6)}, ${displayCoordinates.lng.toFixed(publicApproximate ? 3 : 6)}${publicApproximate ? "（概略）" : ""}` : PUBLIC_VIEW ? "非公開" : "未特定"}</span></div>
      <div class="detail-row"><span>場所確認</span><span>${escapeHtml(locationStatusDisplayLabel(record))}</span></div>
      ${record.locationCandidateSource ? `<div class="detail-row"><span>場所候補根拠</span><span>${escapeHtml(locationCandidateSourceLabel(record.locationCandidateSource))} / 確度${Math.round(Number(record.locationCandidateConfidence || 0) * 100)}%${record.locationCandidateOutsideArea ? " / 印西市外" : ""}</span></div>` : ""}
      ${record.locationAskedAt ? `<div class="detail-row"><span>質問日時</span><span>${escapeHtml(formatDateTime(record.locationAskedAt))}</span></div>` : ""}
      ${record.locationContactMethod ? `<div class="detail-row"><span>確認手段</span><span>${escapeHtml(locationContactLabels[record.locationContactMethod] || record.locationContactMethod)}</span></div>` : ""}
      ${record.locationAnsweredAt ? `<div class="detail-row"><span>回答確認</span><span>${escapeHtml(formatDateTime(record.locationAnsweredAt))}</span></div>` : ""}
      ${record.locationAnswerNote ? `<div class="detail-row"><span>場所回答</span><span>${escapeHtml(record.locationAnswerNote)}</span></div>` : ""}
      <div class="detail-row"><span>時刻</span><span>${escapeHtml(formatDateTime(record.observedAt))}${record.observedAtDerived ? `（${escapeHtml(record.evidenceRelativeTime || "相対表記")}から逆算）` : ""}</span></div>
      <div class="detail-row"><span>情報源</span><span>${escapeHtml(sourceLabels[record.sourceType] || record.sourceType)}</span></div>
      ${platform ? `<div class="detail-row"><span>SNS媒体</span><span>${escapeHtml(platformLabels[platform] || platform)}</span></div>` : ""}
      ${!PUBLIC_VIEW && record.sourceUsername ? `<div class="detail-row"><span>投稿者</span><span>@${escapeHtml(record.sourceUsername)}</span></div>` : ""}
      ${!PUBLIC_VIEW ? `<div class="detail-row"><span>担当</span><span>${escapeHtml(record.assignedTo || "-")}</span></div>` : ""}
      ${!PUBLIC_VIEW && record.evidenceOperator ? `<div class="detail-row"><span>確認者</span><span>${escapeHtml(record.evidenceOperator)}</span></div>` : ""}
      ${record.evidenceCheckedAt ? `<div class="detail-row"><span>確認時刻</span><span>${escapeHtml(formatDateTime(record.evidenceCheckedAt))}</span></div>` : ""}
      <div class="detail-row"><span>ハザード</span><span>${riskHits.length ? riskHits.map(escapeHtml).join("、") : "該当なし/未判定"}</span></div>
      <div class="detail-row"><span>写真</span><span>${escapeHtml(photoLabels[record.photoStatus] || record.photoStatus)} / ${escapeHtml(record.photoPrivacy || "internal")}</span></div>
      <div class="detail-row"><span>公開状態</span><span>${escapeHtml(publicationStatusLabel(record.publicationStatus))} / ${escapeHtml(publicLocationPrecisionLabel(record.publicLocationPrecision))}</span></div>
      ${record.evidencePlatform ? `<div class="detail-row"><span>証跡</span><span>${escapeHtml(platformLabels[record.evidencePlatform] || record.evidencePlatform)} / ${escapeHtml(record.evidenceQuery || "-")}</span></div>` : ""}
      ${!PUBLIC_VIEW ? `<div class="detail-row"><span>メモ</span><span>${escapeHtml(record.notes || "-")}</span></div>` : ""}
    </div>
    ${!PUBLIC_VIEW && record.evidenceImage ? `<img class="evidence-preview" src="${record.evidenceImage}" alt="検索画面スクリーンショット切り出し">` : ""}
    ${!PUBLIC_VIEW && isHttpUrl(record.photoUrl) && record.photoUrl !== record.evidenceImage ? `<a href="${escapeAttribute(record.photoUrl)}" target="_blank" rel="noreferrer"><img class="evidence-preview" src="${escapeAttribute(record.photoUrl)}" alt="投稿に添付された被害候補写真" loading="lazy"></a>` : ""}
    ${!PUBLIC_VIEW && record.sourceText ? `<div class="source-text-block"><strong>投稿本文・要約</strong><p>${escapeHtml(record.sourceText)}</p></div>` : ""}
    ${!PUBLIC_VIEW && record.sourceComments ? `<div class="source-text-block"><strong>場所に関係するコメント</strong><p>${escapeHtml(record.sourceComments)}</p></div>` : ""}
    ${!PUBLIC_VIEW && record.evidenceOcrText ? `<pre class="evidence-ocr">${escapeHtml(record.evidenceOcrText)}</pre>` : ""}
    ${PUBLIC_VIEW ? "" : `<div class="detail-actions">
      ${record.sourceUrl && locationStatus !== "pinned" ? `<button class="tool-button primary" type="button" data-action="ask-location">場所を質問（コメント / DM）</button>` : ""}
      ${(record.sourceText || record.sourceComments || record.evidenceOcrText) ? `<button class="tool-button" type="button" data-action="search-location">本文・コメントから場所候補</button>` : ""}
      ${locationStatus !== "pinned" ? `<button class="tool-button" type="button" data-action="locate">${locationStatus === "identified" ? "場所候補を地図で確認してピン" : "回答後、地図でピンを置く"}</button>` : ""}
      <button class="tool-button" type="button" data-action="edit">編集</button>
      <button class="tool-button" type="button" data-action="verified">確認済</button>
      <button class="tool-button" type="button" data-action="photo">写真確認済</button>
      <button class="tool-button" type="button" data-action="actioning">対応中</button>
      <button class="tool-button" type="button" data-action="resolved">解消済</button>
      ${record.evidenceImage ? `<button class="tool-button" type="button" data-action="download-evidence">証跡画像DL</button>` : ""}
      ${record.sourceUrl ? `<a class="tool-button" href="${escapeAttribute(record.sourceUrl)}" target="_blank" rel="noreferrer">根拠を開く</a>` : ""}
      <button class="tool-button danger" type="button" data-action="delete">🗑 削除</button>
    </div>`}
  `;
  detail.querySelectorAll("[data-action]").forEach(button => {
    button.addEventListener("click", () => handleDetailAction(button.dataset.action));
  });
}

function selectRecord(id, panTo, options = {}) {
  selectedId = id;
  const record = records.find(item => item.id === id);
  const roadGeometry = getDisplayRoadGeometry(record);
  const displayCoordinates = getDisplayCoordinates(record) || roadGeometryCenter(roadGeometry);
  if (record && panTo && roadGeometry) {
    map.fitBounds(L.latLngBounds(roadGeometry).pad(0.5), { maxZoom: 16 });
  } else if (record && panTo && displayCoordinates) {
    map.setView([displayCoordinates.lat, displayCoordinates.lng], Math.max(map.getZoom(), 15));
  }
  if (options.preserveMap) {
    renderList();
    renderDetail();
  } else {
    renderAll();
  }
}

function openRoadStatusDialog() {
  const checkedAt = incidentDateTimeInput();
  openRecordDialog({
    category: "traffic",
    severity: "high",
    sourceType: "citizen",
    passability: "impassable",
    passabilityMode: "all",
    passabilityCheckedAt: checkedAt,
    observedAt: checkedAt
  });
}

function openRecordDialog(seed = {}) {
  const record = seed.id ? records.find(item => item.id === seed.id) : null;
  const dialog = document.getElementById("record-dialog");
  document.getElementById("record-dialog-title").textContent = record
    ? getRoadGeometry(record) ? "道路区間編集" : "地点編集"
    : seed.category === "traffic" ? "道路通行情報を追加" : "地点追加";
  document.getElementById("delete-record-button").style.visibility = record ? "visible" : "hidden";
  recordFormLocationCandidate = null;

  const seedHasCoordinates = hasCoordinates(seed);
  const values = record || {
    id: "",
    category: seed.category || "road_flood",
    status: seed.status || "unconfirmed",
    severity: seed.severity || "medium",
    sourceType: seed.sourceType || "sns",
    title: seed.title || "",
    locationName: seed.locationName || "",
    lat: seedHasCoordinates ? seed.lat : null,
    lng: seedHasCoordinates ? seed.lng : null,
    locationStatus: seed.locationStatus || (seedHasCoordinates ? "pinned" : "unknown"),
    locationContactMethod: seed.locationContactMethod || "",
    locationAnsweredAt: seed.locationAnsweredAt || "",
    locationAnswerNote: seed.locationAnswerNote || "",
    observedAt: seed.observedAt || "",
    assignedTo: seed.assignedTo || "",
    sourceUrl: seed.sourceUrl || "",
    sourceText: seed.sourceText || "",
    sourceComments: seed.sourceComments || "",
    publicationStatus: seed.publicationStatus || "internal",
    publicLocationPrecision: seed.publicLocationPrecision || (seed.category === "rescue_request" ? "approximate" : "hidden"),
    passability: seed.passability || "none",
    passabilityMode: seed.passabilityMode || "unknown",
    passabilityCheckedAt: seed.passabilityCheckedAt || "",
    roadDirection: seed.roadDirection || "unknown",
    roadGeometry: getRoadGeometry(seed) || [],
    photoStatus: seed.photoStatus || "needs-photo",
    photoPrivacy: seed.photoPrivacy || "internal",
    photoUrl: seed.photoUrl || "",
    notes: seed.notes || "",
    hazardFlags: seed.hazardFlags || { flood: false, inland: false, road: false, landslide: false }
  };

  setFormValue("record-id", values.id || "");
  setFormValue("record-category", values.category);
  setFormValue("record-status", values.status);
  setFormValue("record-severity", values.severity);
  setFormValue("record-source-type", values.sourceType);
  setFormValue("record-passability", getPassability(values));
  setFormValue("record-passability-mode", values.passabilityMode || "unknown");
  setFormValue("record-passability-checked-at", values.passabilityCheckedAt || "");
  setFormValue("record-road-direction", values.roadDirection || "unknown");
  setFormValue("record-road-geometry", JSON.stringify(getRoadGeometry(values) || []));
  setFormValue("record-title", values.title);
  setFormValue("record-location", values.locationName);
  setFormValue("record-lat", hasCoordinates(values) ? Number(values.lat).toFixed(6) : "");
  setFormValue("record-lng", hasCoordinates(values) ? Number(values.lng).toFixed(6) : "");
  setFormValue("record-location-status", getLocationStatus(values));
  setFormValue("record-location-contact-method", values.locationContactMethod || "");
  setFormValue("record-location-answered-at", values.locationAnsweredAt || "");
  setFormValue("record-location-answer-note", values.locationAnswerNote || "");
  setFormValue("record-observed-at", values.observedAt || "");
  setFormValue("record-assignee", values.assignedTo);
  setFormValue("record-source-url", values.sourceUrl);
  setFormValue("record-source-text", values.sourceText || values.evidenceOcrText || "");
  setFormValue("record-source-comments", values.sourceComments || "");
  setFormValue("record-publication-status", values.publicationStatus || "internal");
  setFormValue("record-public-location-precision", values.publicLocationPrecision || "hidden");
  setFormValue("record-photo-status", values.photoStatus);
  setFormValue("record-photo-privacy", values.photoPrivacy);
  setFormValue("record-photo-url", values.photoUrl);
  setFormValue("record-notes", values.notes);
  document.getElementById("hazard-flood").checked = Boolean(values.hazardFlags?.flood);
  document.getElementById("hazard-inland").checked = Boolean(values.hazardFlags?.inland);
  document.getElementById("hazard-road").checked = Boolean(values.hazardFlags?.road);
  document.getElementById("hazard-landslide").checked = Boolean(values.hazardFlags?.landslide);
  renderRoadGeometrySummary();
  updateRoadColorPreview();

  const formHelp = document.getElementById("record-form-help");
  if (record?.evidencePlatform || getLocationStatus(values) !== "pinned") {
    formHelp.hidden = false;
    formHelp.textContent = getLocationStatus(values) === "pinned"
      ? "最後に、分類・重要度・場所を確認して保存してください。"
      : "場所が分からない間は座標を空欄のまま保存できます。投稿者へ確認後、「地図でピンを置く」から場所を設定してください。";
  } else {
    formHelp.hidden = true;
    formHelp.textContent = "";
  }

  dialog.showModal();
  renderRecordDuplicateWarning();
}

function useMapCenter() {
  const center = map.getCenter();
  setFormValue("record-lat", center.lat.toFixed(6));
  setFormValue("record-lng", center.lng.toFixed(6));
  setFormValue("record-location-status", "pinned");
}

function saveRecordFromForm(event) {
  event.preventDefault();
  const existingId = getFormValue("record-id");
  const existingRecord = existingId ? records.find(item => item.id === existingId) : null;
  const latValue = parseOptionalNumber(getFormValue("record-lat"));
  const lngValue = parseOptionalNumber(getFormValue("record-lng"));
  const roadGeometry = parseRoadGeometry(getFormValue("record-road-geometry"));
  const roadCenter = roadGeometry ? roadGeometryCenter(roadGeometry) : null;
  const record = {
    ...(existingRecord || {}),
    id: existingId || `rec-${Date.now()}`,
    title: getFormValue("record-title"),
    category: getFormValue("record-category"),
    locationName: getFormValue("record-location"),
    lat: roadCenter?.lat ?? latValue,
    lng: roadCenter?.lng ?? lngValue,
    locationStatus: roadGeometry ? "pinned" : getFormValue("record-location-status"),
    locationContactMethod: getFormValue("record-location-contact-method"),
    locationAnsweredAt: getFormValue("record-location-answered-at"),
    locationAnswerNote: getFormValue("record-location-answer-note"),
    observedAt: getFormValue("record-observed-at"),
    incidentDate: existingRecord?.incidentDate || getFormValue("incident-date"),
    sourceType: getFormValue("record-source-type"),
    sourceUrl: getFormValue("record-source-url"),
    sourceText: getFormValue("record-source-text"),
    sourceComments: getFormValue("record-source-comments"),
    publicationStatus: getFormValue("record-publication-status"),
    publicLocationPrecision: getFormValue("record-public-location-precision"),
    status: getFormValue("record-status"),
    severity: getFormValue("record-severity"),
    passability: getFormValue("record-passability"),
    passabilityMode: getFormValue("record-passability-mode"),
    passabilityCheckedAt: getFormValue("record-passability-checked-at"),
    roadDirection: getFormValue("record-road-direction"),
    roadGeometry: roadGeometry || [],
    photoStatus: getFormValue("record-photo-status"),
    photoUrl: getFormValue("record-photo-url"),
    photoPrivacy: getFormValue("record-photo-privacy"),
    assignedTo: getFormValue("record-assignee"),
    notes: getFormValue("record-notes"),
    hazardFlags: {
      flood: document.getElementById("hazard-flood").checked,
      inland: document.getElementById("hazard-inland").checked,
      road: document.getElementById("hazard-road").checked,
      landslide: document.getElementById("hazard-landslide").checked
    }
  };

  if (recordFormLocationCandidate) {
    Object.assign(record, locationCandidateAuditFields(recordFormLocationCandidate));
  }

  if ((record.lat === null) !== (record.lng === null)) {
    alert("緯度と経度は両方入力するか、両方空欄にしてください。");
    return;
  }
  if (!hasCoordinates(record) && record.locationStatus === "pinned") record.locationStatus = "unknown";
  if (record.category === "rescue_request" && record.publicationStatus === "published" && record.publicLocationPrecision === "exact") {
    alert("救助・安否確認要請の正確な位置は公開できません。『概略位置』または『位置を非公開』を選んでください。");
    return;
  }

  const duplicates = detectDuplicates(record, existingId);
  if (duplicates.length && !confirmDuplicateRegistration(duplicates)) return;

  records = existingId
    ? records.map(item => (item.id === existingId ? record : item))
    : [...records, record];
  selectedId = record.id;
  persistRecords();
  document.getElementById("record-dialog").close();
  renderAll();
}

function deleteCurrentRecord() {
  const id = getFormValue("record-id");
  if (!id) return;
  if (!confirm("この地点を削除しますか。")) return;
  records = records.filter(record => record.id !== id);
  selectedId = null;
  persistRecords();
  document.getElementById("record-dialog").close();
  renderAll();
}

function handleDetailAction(action) {
  const record = records.find(item => item.id === selectedId);
  if (!record) return;
  if (action === "edit") {
    openRecordDialog({ id: record.id });
    return;
  }
  if (action === "download-evidence") {
    downloadDataUrl(record.evidenceImage, `evidence-${record.id}.jpg`);
    return;
  }
  if (action === "ask-location") {
    locationContactRecordId = record.id;
    document.getElementById("location-contact-dialog").showModal();
    return;
  }
  if (action === "search-location") {
    openLocationSearchDialog({ source: "record", recordId: record.id });
    return;
  }
  if (action === "locate") {
    startLocationPick(record.id);
    return;
  }
  if (action === "delete") {
    // 誤登録の取り消し用。取り消し（アンドゥ）はないため必ず確認を挟む
    if (!confirm(`「${record.title || "この地点"}」を削除しますか。元に戻せません。`)) return;
    records = records.filter(item => item.id !== record.id);
    selectedId = null;
    persistRecords();
    renderAll();
    return;
  }
  if (action === "photo") {
    record.photoStatus = "official-verified";
    record.photoPrivacy = record.photoPrivacy || "internal";
  } else {
    record.status = action;
  }
  persistRecords();
  renderAll();
}

function beginLocationContact(method) {
  beginLocationContactForRecord(locationContactRecordId, method);
}

function beginLocationContactForRecord(recordId, method) {
  const record = records.find(item => item.id === recordId);
  if (!record) return;
  const question = buildLocationQuestion(method);
  navigator.clipboard?.writeText(question).catch(() => {});
  const opened = window.open(record.sourceUrl, "_blank");
  if (opened) opened.opener = null;
  if (getLocationStatus(record) !== "pinned") record.locationStatus = "asked";
  record.locationContactMethod = method;
  record.locationAskedAt = nowLocalInput();
  record.locationAskedBy = record.evidenceOperator || loadOperator();
  record.assignedTo = record.assignedTo === "場所確認待ち" ? "投稿者へ確認中" : record.assignedTo;
  locationContactRecordId = null;
  const dialog = document.getElementById("location-contact-dialog");
  if (dialog.open) dialog.close();
  persistRecords();
  renderAll();
  document.getElementById("map-status").textContent = `${locationContactLabels[method]}用の質問文をコピーしました。元投稿を開いて貼り付けてください。`;
}

function buildLocationQuestion(method) {
  const body = "印西市内の災害状況確認のため、差し支えない範囲で撮影場所（町名・道路名・目印）と撮影時刻、現在も同じ状況かを教えていただけますか。個人名・電話番号・個人宅の詳細住所は書かないでください。";
  return method === "dm" ? `突然のご連絡失礼します。${body}` : body;
}

function startLocationPick(recordId) {
  const record = records.find(item => item.id === recordId);
  if (!record) return;
  locationPickRecordId = recordId;
  selectedId = recordId;
  document.getElementById("location-pick-banner").hidden = false;
  document.querySelector(".map-pane").classList.add("is-location-pick");
  document.getElementById("map-status").textContent = "投稿者から確認できた場所を地図上でクリックしてください。";
  if (hasCoordinates(record)) map.setView([Number(record.lat), Number(record.lng)], Math.max(map.getZoom(), 15));
  else map.fitBounds(INZAI_BOUNDS);
  document.querySelector(".map-pane").scrollIntoView({ behavior: "smooth", block: "center" });
  scheduleMapResize();
}

function completeLocationPick(latlng) {
  const record = records.find(item => item.id === locationPickRecordId);
  if (!record) {
    cancelLocationPick();
    return;
  }
  record.lat = Number(latlng.lat.toFixed(6));
  record.lng = Number(latlng.lng.toFixed(6));
  if (record.locationStatus === "asked" && !record.locationAnsweredAt) record.locationAnsweredAt = nowLocalInput();
  record.locationStatus = "pinned";
  if (!record.locationName || ["場所未特定", "位置未確定"].includes(record.locationName)) {
    record.locationName = "地図指定地点";
  }
  locationPickRecordId = null;
  document.getElementById("location-pick-banner").hidden = true;
  document.querySelector(".map-pane").classList.remove("is-location-pick");
  selectedId = record.id;
  persistRecords();
  ensureRecordsOverlayOn();   // 置いたピンがレイヤーオフで見えないのを防ぐ（2026-09-25）
  map.setView([record.lat, record.lng], Math.max(map.getZoom(), 15));
  renderAll();
  document.getElementById("map-status").textContent = `ピンを置きました（地図では${recordMarkerShapeLabel(record)}）。`;
  openRecordDialog({ id: record.id });
}

function cancelLocationPick() {
  locationPickRecordId = null;
  document.getElementById("location-pick-banner").hidden = true;
  document.querySelector(".map-pane").classList.remove("is-location-pick");
  document.getElementById("map-status").textContent = `公開レイヤー接続済み・確認日 ${SOURCE_CHECKED_AT}`;
}

function startRoadSectionSelection() {
  const geometry = parseRoadGeometry(getFormValue("record-road-geometry")) || [];
  roadDrawingOriginal = geometry.map(point => [...point]);
  roadDrawingPoints = geometry.map(point => [...point]);
  roadDrawingMode = true;
  clickAddMode = false;
  document.getElementById("map-click-button").setAttribute("aria-pressed", "false");
  document.getElementById("record-dialog").close();
  document.getElementById("road-draw-banner").hidden = false;
  document.querySelector(".map-pane").classList.add("is-road-drawing");
  renderRoadDrawingPreview();
  if (roadDrawingPoints.length >= 2) map.fitBounds(L.latLngBounds(roadDrawingPoints).pad(0.35));
  scheduleMapResize();
}

function addRoadSectionPoint(latlng) {
  if (!roadDrawingMode) return;
  roadDrawingPoints.push([Number(latlng.lat.toFixed(6)), Number(latlng.lng.toFixed(6))]);
  renderRoadDrawingPreview();
}

function undoRoadSectionPoint() {
  roadDrawingPoints.pop();
  renderRoadDrawingPreview();
}

function cancelRoadSectionSelection() {
  setFormValue("record-road-geometry", JSON.stringify(roadDrawingOriginal));
  closeRoadSectionSelection();
}

function finishRoadSectionSelection() {
  if (roadDrawingPoints.length < 2) return;
  setFormValue("record-road-geometry", JSON.stringify(roadDrawingPoints));
  const center = roadGeometryCenter(roadDrawingPoints);
  if (center) {
    setFormValue("record-lat", center.lat.toFixed(6));
    setFormValue("record-lng", center.lng.toFixed(6));
    setFormValue("record-location-status", "pinned");
  }
  closeRoadSectionSelection();
}

function closeRoadSectionSelection() {
  roadDrawingMode = false;
  roadDrawingLayer.clearLayers();
  document.getElementById("road-draw-banner").hidden = true;
  document.querySelector(".map-pane").classList.remove("is-road-drawing");
  document.getElementById("record-dialog").showModal();
  renderRoadGeometrySummary();
  renderRecordDuplicateWarning();
}

function clearRoadSection() {
  setFormValue("record-road-geometry", "[]");
  renderRoadGeometrySummary();
}

function renderRoadDrawingPreview() {
  roadDrawingLayer.clearLayers();
  if (roadDrawingPoints.length >= 2) {
    roadDrawingLayer.addLayer(L.polyline(roadDrawingPoints, {
      color: "#b8322c",
      weight: 7,
      opacity: 0.94,
      dashArray: "10 7",
      interactive: false
    }));
  }
  roadDrawingPoints.forEach((point, index) => {
    const marker = L.circleMarker(point, {
      radius: 9,
      color: "#ffffff",
      weight: 3,
      fillColor: "#b8322c",
      fillOpacity: 1,
      interactive: false
    });
    const pointLabel = index === 0
      ? "始点"
      : index === roadDrawingPoints.length - 1
        ? "終点"
        : `中間${index}`;
    marker.bindTooltip(pointLabel, {
      permanent: true,
      direction: "top",
      offset: [0, -8]
    });
    roadDrawingLayer.addLayer(marker);
  });
  const status = document.getElementById("road-draw-status");
  status.textContent = roadDrawingPoints.length === 0
    ? "まず通行止め区間の始点となる交差点を選んでください。"
    : roadDrawingPoints.length === 1
      ? "次の交差点を選んでください。曲がる道路では中間点を続けて追加できます。"
      : `${roadDrawingPoints.length}点・${formatRoadDistance(roadDrawingPoints)}。曲がりに沿って点を追加するか、この区間で確定してください。`;
  document.getElementById("road-draw-undo-button").disabled = roadDrawingPoints.length === 0;
  document.getElementById("road-draw-finish-button").disabled = roadDrawingPoints.length < 2;
}

function renderRoadGeometrySummary() {
  const geometry = parseRoadGeometry(getFormValue("record-road-geometry"));
  const node = document.getElementById("record-road-geometry-summary");
  node.textContent = geometry
    ? `道路区間を設定済み（${geometry.length}点・${formatRoadDistance(geometry)}）`
    : "区間未設定（通行止め・通行不能は地図上に×で表示）";
  document.getElementById("record-road-clear-button").disabled = !geometry;
  document.getElementById("record-road-draw-button").textContent = geometry ? "道路区間を変更" : "道路区間を地図で指定";
}

function updateRoadColorPreview() {
  const passability = getFormValue("record-passability");
  const colors = {
    closed: "#b8322c",
    impassable: "#b8322c",
    restricted: "#c96321",
    reopened: "#24745a",
    passed: "#2365a8",
    none: "#6b737a"
  };
  const node = document.getElementById("record-road-color-preview");
  node.querySelector("span").style.background = colors[passability] || colors.none;
  node.querySelector("strong").textContent = `${passabilityLabels[passability] || passabilityLabels.none}の表示色`;
}

function toggleClickAddMode() {
  clickAddMode = !clickAddMode;
  const button = document.getElementById("map-click-button");
  button.setAttribute("aria-pressed", String(clickAddMode));
  document.getElementById("map-status").textContent = clickAddMode
    ? "地図上をクリックすると被害候補を追加します。"
    : `公開レイヤー接続済み・確認日 ${SOURCE_CHECKED_AT}`;
}

function importCsv(event) {
  event.preventDefault();
  const text = document.getElementById("csv-input").value.trim();
  if (!text) return;
  const imported = parseCsv(text).map(row => normalizeImportedRow(row)).filter(Boolean);
  if (!imported.length) {
    alert("取り込める行がありませんでした。");
    return;
  }
  records = [...records, ...imported];
  selectedId = imported[0].id;
  persistRecords();
  document.getElementById("import-dialog").close();
  renderAll();
}

function openScreenshotDialog(seed = {}) {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  setFormValue("evidence-platform", seed.platform || getFormValue("evidence-platform") || "instagram");
  setFormValue("evidence-query", seed.query || "");
  setFormValue("evidence-url", seed.url || "");
  setFormValue("evidence-operator", seed.operator || loadOperator());
  setFormValue("evidence-observed-at", seed.observedAt || "");
  setFormValue("evidence-checked-at", seed.checkedAt || local);
  setFormValue("evidence-notes", seed.notes || "");
  setFormValue("evidence-ocr-text", "");
  document.getElementById("ocr-status").textContent = "OCR未実行";
  document.getElementById("ocr-status").classList.remove("is-active");
  document.getElementById("screenshot-dialog").showModal();
  drawScreenshotCanvas();
  renderEvidenceDuplicateWarning();
}

async function loadScreenshotFile(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  await loadScreenshotBlob(file, { inspectGps: true });
}

function handleScreenshotPaste(event) {
  const imageItem = Array.from(event.clipboardData?.items || []).find(item => item.type.startsWith("image/"));
  if (!imageItem) return;
  event.preventDefault();
  loadScreenshotBlob(imageItem.getAsFile(), { inspectGps: true });
}

function bindScreenshotDropZone() {
  const zone = document.getElementById("paste-zone");
  zone.addEventListener("dragover", event => {
    event.preventDefault();
    zone.classList.add("is-dragover");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("is-dragover"));
  zone.addEventListener("drop", event => {
    event.preventDefault();
    zone.classList.remove("is-dragover");
    const file = Array.from(event.dataTransfer?.files || []).find(item => item.type.startsWith("image/"));
    if (file) loadScreenshotBlob(file, { inspectGps: true });
  });
  zone.addEventListener("click", () => zone.focus());
}

async function captureScreen() {
  const status = document.getElementById("ocr-status");
  if (!navigator.mediaDevices?.getDisplayMedia) {
    alert("このブラウザでは画面キャプチャが利用できません。スクリーンショットを貼り付けるか、画像を選択してください。");
    appendSystemWorkLog("SNS画面キャプチャ", "blocked", "このブラウザは画面キャプチャAPIに対応していません。", "画像ファイルまたは貼り付けで証跡を登録する");
    return;
  }
  let stream = null;
  try {
    setFormValue("evidence-ocr-text", "");
    screenshotState.relativeTime = null;
    screenshotState.locationCandidate = null;
    screenshotState.gpsInspectionState = "not-checked";
    screenshotState.autoGpsRecordId = null;
    status.classList.add("is-active");
    status.textContent = "共有画面で、投稿を表示したSNSタブを選んでください...";
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 5 } },
      audio: false,
      preferCurrentTab: false,
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
      systemAudio: "exclude"
    });
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await waitForCapturedFrame(video);
    if (!video.videoWidth || !video.videoHeight) throw new Error("共有画面の画像サイズを取得できませんでした");
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (isCanvasBlank(canvas, context)) throw new Error("共有画面が白紙として取得されました");
    const blob = await canvasToBlob(canvas, "image/jpeg", 0.9);
    if (!blob) throw new Error("共有画面を画像へ変換できませんでした");
    loadScreenshotBlob(blob);
  } catch (error) {
    if (error?.name === "NotAllowedError" || error?.name === "AbortError") {
      status.textContent = "画面共有はキャンセルされました。必要なときにもう一度お試しください。";
    } else {
      status.textContent = `画面を取得できませんでした。${error?.message || "画像選択または貼り付けをお試しください。"}`;
      appendSystemWorkLog("SNS画面キャプチャ", "blocked", status.textContent, "SNSタブを明示選択して再試行し、難しい場合は画像貼り付けを利用する");
    }
  } finally {
    stream?.getTracks().forEach(track => track.stop());
    status.classList.remove("is-active");
  }
}

function waitForCapturedFrame(video) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = callback => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(() => finish(() => reject(new Error("共有画面の読み込みがタイムアウトしました"))), 5000);
    const ready = () => {
      if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        video.requestVideoFrameCallback(() => finish(resolve));
      } else {
        requestAnimationFrame(() => requestAnimationFrame(() => finish(resolve)));
      }
    };
    video.addEventListener("loadeddata", ready, { once: true });
    video.addEventListener("resize", ready, { once: true });
    ready();
  });
}

function isCanvasBlank(canvas, context) {
  const sampleWidth = Math.min(canvas.width, 80);
  const sampleHeight = Math.min(canvas.height, 45);
  const sample = document.createElement("canvas");
  sample.width = sampleWidth;
  sample.height = sampleHeight;
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  sampleContext.drawImage(canvas, 0, 0, sampleWidth, sampleHeight);
  const data = sampleContext.getImageData(0, 0, sampleWidth, sampleHeight).data;
  let min = 255;
  let max = 0;
  let alphaCount = 0;
  for (let index = 0; index < data.length; index += 4) {
    const luminance = (data[index] + data[index + 1] + data[index + 2]) / 3;
    min = Math.min(min, luminance);
    max = Math.max(max, luminance);
    if (data[index + 3] > 0) alphaCount += 1;
  }
  return alphaCount === 0 || (min > 248 && max - min < 3);
}

function canvasToBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

async function loadScreenshotBlob(blob, options = {}) {
  if (!blob) return;
  const gpsInspection = options.inspectGps
    ? await inspectImageGps(blob)
    : { state: "not-checked", candidate: null };
  const gpsCandidate = gpsInspection.candidate;
  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      screenshotState.image = image;
      screenshotState.crop = null;
      screenshotState.relativeTime = null;
      screenshotState.locationCandidate = gpsCandidate;
      screenshotState.gpsInspectionState = gpsInspection.state;
      if (!gpsCandidate) screenshotState.autoGpsRecordId = null;
      setFormValue("evidence-ocr-text", "");
      drawScreenshotCanvas();
      if (gpsCandidate) autoSaveGpsDraft(gpsCandidate);
      document.getElementById("ocr-status").textContent = gpsCandidate
        ? `GPSあり（${gpsCandidate.lat.toFixed(6)}, ${gpsCandidate.lng.toFixed(6)}）。内部確認中のピンとして自動保存しました。`
        : gpsInspection.state === "absent"
          ? "GPS情報なし。本文・コメント・OCRから場所候補を確認してください。"
          : gpsInspection.state === "unavailable"
            ? "GPS情報を判定できませんでした。写真形式または解析機能の読み込みを確認してください。"
            : "画面キャプチャには元写真のGPSは含まれません。投稿部分を囲んでOCRしてください。";
      renderEvidenceDuplicateWarning();
    };
    image.onerror = () => {
      document.getElementById("ocr-status").textContent = "画像を読み込めませんでした。別の画像でお試しください。";
      appendSystemWorkLog("SNS証跡画像", "blocked", "選択または貼り付けた画像を読み込めませんでした。", "別形式の画像で再試行する");
    };
    image.src = reader.result;
  };
  reader.onerror = () => {
    document.getElementById("ocr-status").textContent = "画像ファイルを読み込めませんでした。";
  };
  reader.readAsDataURL(blob);
}

async function inspectImageGps(blob) {
  if (!window.exifr?.gps) return { state: "unavailable", candidate: null };
  try {
    const gps = await window.exifr.gps(blob);
    const lat = Number(gps?.latitude);
    const lng = Number(gps?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { state: "absent", candidate: null };
    const candidate = {
      title: "元画像GPS位置",
      lat,
      lng,
      source: "image-exif",
      confidence: 1,
      query: "EXIF GPS",
      reason: "選択した元画像に記録されたGPS緯度経度",
      outsideInzai: !INZAI_BOUNDS.contains([lat, lng]),
      autoPin: true
    };
    return { state: "found", candidate };
  } catch {
    return { state: "unavailable", candidate: null };
  }
}

function autoSaveGpsDraft(candidate) {
  const checkedAt = getFormValue("evidence-checked-at") || nowLocalInput();
  const observedAt = getFormValue("evidence-observed-at") || checkedAt;
  const platform = getFormValue("evidence-platform") || "other";
  const existingId = screenshotState.autoGpsRecordId;
  const existing = existingId ? records.find(record => record.id === existingId) : null;
  const id = existing?.id || `gps-draft-${Date.now()}`;
  const draft = {
    ...(existing || {}),
    id,
    title: existing?.title && !existing.autoGpsDraft ? existing.title : "GPS付き写真（内容確認待ち）",
    category: existing?.category || "other",
    locationName: "元画像GPS位置",
    lat: candidate.lat,
    lng: candidate.lng,
    locationStatus: "pinned",
    observedAt,
    incidentDate: getFormValue("incident-date"),
    sourceType: platform === "web" ? "web" : "sns",
    sourceUrl: getFormValue("evidence-url"),
    status: existing?.status || "unconfirmed",
    severity: existing?.severity || "medium",
    passability: existing?.passability || "none",
    passabilityMode: existing?.passabilityMode || "unknown",
    passabilityCheckedAt: existing?.passabilityCheckedAt || observedAt,
    photoStatus: existing?.photoStatus || "needs-photo",
    photoUrl: existing?.photoUrl || "",
    photoPrivacy: "internal",
    assignedTo: "画像内容・位置確認待ち",
    notes: "元画像のEXIF GPSだけを自動保存した確認待ち記録。画像証跡と投稿内容は未確定。",
    hazardFlags: existing?.hazardFlags || { flood: false, inland: false, road: false, landslide: false },
    evidencePlatform: platform,
    evidenceQuery: getFormValue("evidence-query"),
    evidenceOperator: getFormValue("evidence-operator"),
    evidenceCheckedAt: checkedAt,
    sourceText: existing?.sourceText || "",
    sourceComments: existing?.sourceComments || "",
    publicationStatus: "internal",
    publicLocationPrecision: "hidden",
    ...locationCandidateAuditFields(candidate, checkedAt),
    autoGpsDraft: true
  };
  records = existing
    ? records.map(record => record.id === id ? draft : record)
    : [...records, draft];
  screenshotState.autoGpsRecordId = id;
  selectedId = id;
  persistRecords();
  renderAll();
  map.setView([candidate.lat, candidate.lng], 16);
}

function bindCropCanvas() {
  const canvas = document.getElementById("screenshot-canvas");
  canvas.addEventListener("pointerdown", event => {
    if (!screenshotState.image) return;
    const point = canvasPoint(event, canvas);
    screenshotState.dragging = true;
    screenshotState.start = point;
    screenshotState.crop = { x: point.x, y: point.y, w: 1, h: 1 };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (!screenshotState.dragging || !screenshotState.start) return;
    const point = canvasPoint(event, canvas);
    const x = Math.min(point.x, screenshotState.start.x);
    const y = Math.min(point.y, screenshotState.start.y);
    const w = Math.abs(point.x - screenshotState.start.x);
    const h = Math.abs(point.y - screenshotState.start.y);
    screenshotState.crop = clampCrop({ x, y, w, h }, canvas);
    drawScreenshotCanvas();
  });
  canvas.addEventListener("pointerup", event => {
    screenshotState.dragging = false;
    canvas.releasePointerCapture(event.pointerId);
  });
}

function drawScreenshotCanvas() {
  const canvas = document.getElementById("screenshot-canvas");
  const ctx = canvas.getContext("2d");
  if (!screenshotState.image) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#f6fafc";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#5d6b74";
    ctx.font = "14px sans-serif";
    ctx.fillText("スクリーンショットを貼り付けるか画像を選択してください", 24, 48);
    return;
  }

  const image = screenshotState.image;
  const maxWidth = 720;
  const maxHeight = 520;
  const scale = Math.min(maxWidth / image.naturalWidth, maxHeight / image.naturalHeight, 1);
  screenshotState.scale = scale;
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  if (!screenshotState.crop) {
    screenshotState.crop = {
      x: Math.round(canvas.width * 0.08),
      y: Math.round(canvas.height * 0.10),
      w: Math.round(canvas.width * 0.84),
      h: Math.round(canvas.height * 0.58)
    };
  }

  const crop = clampCrop(screenshotState.crop, canvas);
  screenshotState.crop = crop;
  ctx.save();
  ctx.fillStyle = "rgba(22, 33, 42, 0.42)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.clearRect(crop.x, crop.y, crop.w, crop.h);
  ctx.strokeStyle = "#0c6e99";
  ctx.lineWidth = 3;
  ctx.strokeRect(crop.x + 1.5, crop.y + 1.5, crop.w - 3, crop.h - 3);
  ctx.restore();
}

function canvasPoint(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height
  };
}

function clampCrop(crop, canvas) {
  const x = Math.max(0, Math.min(crop.x, canvas.width - 1));
  const y = Math.max(0, Math.min(crop.y, canvas.height - 1));
  const w = Math.max(1, Math.min(crop.w, canvas.width - x));
  const h = Math.max(1, Math.min(crop.h, canvas.height - y));
  return { x, y, w, h };
}

function resetCrop() {
  screenshotState.crop = null;
  drawScreenshotCanvas();
}

function clearScreenshot() {
  screenshotState = {
    image: null,
    scale: 1,
    crop: null,
    dragging: false,
    start: null,
    locationCandidate: null,
    relativeTime: null,
    gpsInspectionState: "not-checked",
    autoGpsRecordId: null
  };
  document.getElementById("screenshot-file").value = "";
  setFormValue("evidence-ocr-text", "");
  document.getElementById("ocr-status").textContent = "OCR未実行";
  document.getElementById("ocr-status").classList.remove("is-active");
  drawScreenshotCanvas();
  renderEvidenceDuplicateWarning();
}

async function runEvidenceOcr() {
  const dataUrl = getCroppedEvidenceDataUrl();
  if (!dataUrl) {
    alert("スクリーンショットを読み込んで、文字を抽出する範囲を指定してください。");
    return;
  }
  if (!window.Tesseract?.recognize) {
    alert("OCR機能を読み込めませんでした。通信状態を確認して再読み込みしてください。");
    appendSystemWorkLog("SNS画像OCR", "blocked", "OCRライブラリを読み込めませんでした。", "通信状態とCDN接続を確認する");
    return;
  }

  const button = document.getElementById("run-ocr-button");
  const status = document.getElementById("ocr-status");
  button.disabled = true;
  status.classList.add("is-active");
  status.textContent = "OCR準備中...";
  try {
    const result = await window.Tesseract.recognize(dataUrl, "jpn+eng", {
      logger(message) {
        if (message.status === "recognizing text") {
          status.textContent = `OCR解析中 ${Math.round((message.progress || 0) * 100)}%`;
        }
      }
    });
    const text = String(result?.data?.text || "").trim();
    setFormValue("evidence-ocr-text", text);
    status.textContent = text ? `OCR完了 ${text.length}文字。場所候補を確認中...` : "文字を認識できませんでした";
    screenshotState.relativeTime = text
      ? deriveObservedAtFromRelativeText(text, getFormValue("evidence-checked-at") || nowLocalInput())
      : null;
    if (screenshotState.relativeTime) {
      setFormValue("evidence-observed-at", screenshotState.relativeTime.observedAt);
    }
    if (screenshotState.locationCandidate?.source !== "image-exif") {
      screenshotState.locationCandidate = text ? await suggestLocationFromOcr(text) : null;
    }
    if (text) {
      const messages = [`OCR完了 ${text.length}文字`];
      if (screenshotState.relativeTime) {
        messages.push(`${screenshotState.relativeTime.label}から投稿時刻を逆算`);
      }
      if (screenshotState.locationCandidate) messages.push(`場所候補: ${screenshotState.locationCandidate.title}`);
      else messages.push("場所は未特定");
      status.textContent = messages.join(" / ");
    }
    renderEvidenceDuplicateWarning();
  } catch (error) {
    status.textContent = "OCRに失敗しました。切り出し範囲を調整して再実行してください。";
    appendSystemWorkLog("SNS画像OCR", "testing", `OCRに失敗しました: ${error?.message || "不明なエラー"}`, "投稿本文だけを囲んで再実行し、難しい場合は本文を手入力する");
  } finally {
    button.disabled = false;
    status.classList.remove("is-active");
  }
}

function getCroppedEvidenceDataUrl() {
  if (!screenshotState.image || !screenshotState.crop) return "";
  const crop = screenshotState.crop;
  const scale = screenshotState.scale || 1;
  const sourceX = Math.round(crop.x / scale);
  const sourceY = Math.round(crop.y / scale);
  const sourceW = Math.round(crop.w / scale);
  const sourceH = Math.round(crop.h / scale);
  const maxOutputWidth = 1200;
  const outputScale = Math.min(maxOutputWidth / sourceW, 1);
  const output = document.createElement("canvas");
  output.width = Math.max(1, Math.round(sourceW * outputScale));
  output.height = Math.max(1, Math.round(sourceH * outputScale));
  output.getContext("2d").drawImage(
    screenshotState.image,
    sourceX,
    sourceY,
    sourceW,
    sourceH,
    0,
    0,
    output.width,
    output.height
  );
  return output.toDataURL("image/jpeg", 0.84);
}

function downloadCrop() {
  const dataUrl = getCroppedEvidenceDataUrl();
  if (!dataUrl) {
    alert("スクリーンショットを読み込んでください。");
    return;
  }
  downloadDataUrl(dataUrl, `sns-evidence-${dateStamp()}.jpg`);
}

function saveScreenshotEvidence(event) {
  event.preventDefault();
  const dataUrl = getCroppedEvidenceDataUrl();
  if (!dataUrl) {
    alert("スクリーンショットを読み込んでください。");
    return;
  }
  const platform = getFormValue("evidence-platform");
  const query = getFormValue("evidence-query");
  const operator = getFormValue("evidence-operator");
  const checkedAt = getFormValue("evidence-checked-at");
  const ocrText = getFormValue("evidence-ocr-text");
  const locationCandidate = screenshotState.locationCandidate;
  const autoGpsRecordId = screenshotState.autoGpsRecordId;
  const record = {
    id: autoGpsRecordId || `rec-${Date.now()}`,
    title: ocrText ? truncateText(ocrText, 72) : `${platformLabels[platform] || "検索"}証跡: ${query || "検索結果"}`,
    category: inferCategory(ocrText),
    locationName: locationCandidate?.title || "場所未特定",
    lat: locationCandidate?.lat ?? null,
    lng: locationCandidate?.lng ?? null,
    locationStatus: locationCandidate?.autoPin ? "pinned" : locationCandidate ? "identified" : "unknown",
    observedAt: getFormValue("evidence-observed-at"),
    incidentDate: getFormValue("incident-date"),
    sourceType: platform === "web" ? "web" : "sns",
    sourceUrl: getFormValue("evidence-url"),
    status: "unconfirmed",
    severity: "medium",
    passability: inferPassability(ocrText),
    passabilityMode: "unknown",
    passabilityCheckedAt: getFormValue("evidence-observed-at") || checkedAt,
    photoStatus: "has-photo",
    photoUrl: "ローカルスクショ証跡",
    photoPrivacy: "internal",
    assignedTo: locationCandidate?.autoPin ? "画像GPS位置確認待ち" : locationCandidate ? "ピン位置確認待ち" : "場所確認待ち",
    notes: getFormValue("evidence-notes") || "スクリーンショットから登録。投稿者へ撮影場所を確認後、地図へピンを設定する。",
    hazardFlags: { flood: false, inland: false, road: false, landslide: false },
    evidencePlatform: platform,
    evidenceQuery: query,
    evidenceOperator: operator,
    evidenceCheckedAt: checkedAt,
    evidenceRelativeTime: screenshotState.relativeTime?.label || "",
    observedAtDerived: Boolean(screenshotState.relativeTime),
    sourceText: ocrText,
    sourceComments: "",
    evidenceOcrText: ocrText,
    evidenceImage: dataUrl,
    publicationStatus: "internal",
    publicLocationPrecision: "hidden",
    locationCandidateSource: locationCandidate?.source || "",
    locationCandidateConfidence: locationCandidate?.confidence ?? null,
    locationCandidateQuery: locationCandidate?.query || "",
    locationCandidateReason: locationCandidate?.reason || "",
    locationCandidateOutsideArea: Boolean(locationCandidate?.outsideInzai),
    locationSearchCheckedAt: locationCandidate ? nowLocalInput() : ""
  };
  const duplicates = detectDuplicates(record, autoGpsRecordId || "");
  if (duplicates.length && !confirmDuplicateRegistration(duplicates)) return;
  saveOperator(operator);
  records = autoGpsRecordId && records.some(item => item.id === autoGpsRecordId)
    ? records.map(item => item.id === autoGpsRecordId ? record : item)
    : [...records, record];
  selectedId = record.id;
  persistRecords();
  document.getElementById("screenshot-dialog").close();
  logSearch({ platform, query, operator, checkedAt, method: "screenshot", resultCount: 1 });
  clearScreenshot();
  renderAll();
  document.getElementById("map-status").textContent = locationCandidate?.autoPin
    ? "元画像のGPS緯度経度でピン留めし、スクリーンショット証跡を登録しました。公開前に位置と内容を確認してください。"
    : "スクリーンショットを登録しました。場所が不明な場合は、元投稿から投稿者へ確認できます。";
}

function downloadDataUrl(dataUrl, filename) {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function normalizeImportedRow(row) {
  let lat = parseOptionalNumber(row.lat || row.latitude || row["緯度"]);
  let lng = parseOptionalNumber(row.lng || row.lon || row.longitude || row["経度"]);
  const roadGeometry = parseRoadGeometry(row.roadGeometry || row.road_geometry || row["道路区間"]);
  const roadCenter = roadGeometry ? roadGeometryCenter(roadGeometry) : null;
  if (roadCenter) {
    lat = roadCenter.lat;
    lng = roadCenter.lng;
  }
  if (!row.title || ((lat === null) !== (lng === null))) return null;
  return {
    id: row.id || `rec-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    title: row.title,
    category: row.category || "other",
    locationName: row.locationName || row.location || row["場所"] || "",
    lat,
    lng,
    locationStatus: row.locationStatus || (lat === null ? "unknown" : "pinned"),
    locationAskedAt: row.locationAskedAt || "",
    locationAskedBy: row.locationAskedBy || "",
    locationContactMethod: row.locationContactMethod || "",
    locationAnsweredAt: row.locationAnsweredAt || "",
    locationAnswerNote: row.locationAnswerNote || "",
    observedAt: row.observedAt || row.time || "",
    incidentDate: row.incidentDate || extractLocalDate(row.observedAt || row.time || row.evidenceCheckedAt || ""),
    sourceType: row.sourceType || "web",
    sourceUrl: row.sourceUrl || "",
    status: row.status || "unconfirmed",
    severity: row.severity || "medium",
    passability: row.passability || (row.category === "traffic" ? "closed" : "none"),
    passabilityMode: row.passabilityMode || "unknown",
    passabilityCheckedAt: row.passabilityCheckedAt || row.observedAt || row.time || "",
    roadDirection: row.roadDirection || "unknown",
    roadGeometry: roadGeometry || [],
    photoStatus: row.photoStatus || "needs-photo",
    photoUrl: row.photoUrl || "",
    photoPrivacy: row.photoPrivacy || "internal",
    assignedTo: row.assignedTo || "",
    notes: row.notes || "",
    evidencePlatform: row.evidencePlatform || "",
    evidenceQuery: row.evidenceQuery || "",
    evidenceOperator: row.evidenceOperator || "",
    evidenceCheckedAt: row.evidenceCheckedAt || "",
    evidenceRelativeTime: row.evidenceRelativeTime || "",
    observedAtDerived: toBool(row.observedAtDerived),
    sourceText: row.sourceText || row.postText || "",
    sourceComments: row.sourceComments || row.comments || "",
    evidenceOcrText: row.evidenceOcrText || "",
    externalId: row.externalId || "",
    sourceUsername: row.sourceUsername || "",
    publicationStatus: row.publicationStatus || "internal",
    publicLocationPrecision: row.publicLocationPrecision || "hidden",
    locationCandidateSource: row.locationCandidateSource || "",
    locationCandidateConfidence: parseOptionalNumber(row.locationCandidateConfidence),
    locationCandidateQuery: row.locationCandidateQuery || "",
    locationCandidateReason: row.locationCandidateReason || "",
    locationCandidateOutsideArea: toBool(row.locationCandidateOutsideArea),
    locationSearchCheckedAt: row.locationSearchCheckedAt || "",
    evidenceImage: "",
    hazardFlags: {
      flood: toBool(row.hazardFlood),
      inland: toBool(row.hazardInland),
      road: toBool(row.hazardRoad),
      landslide: toBool(row.hazardLandslide)
    }
  };
}

function copyCsvTemplate() {
  const template = "title,category,locationName,lat,lng,roadGeometry,roadDirection,incidentDate,locationStatus,locationAskedAt,locationAskedBy,locationContactMethod,locationAnsweredAt,locationAnswerNote,observedAt,sourceType,sourceUrl,status,severity,passability,passabilityMode,passabilityCheckedAt,photoStatus,photoUrl,photoPrivacy,publicationStatus,publicLocationPrecision,hazardFlood,hazardInland,hazardRoad,hazardLandslide,assignedTo,evidencePlatform,evidenceQuery,evidenceOperator,evidenceCheckedAt,evidenceRelativeTime,observedAtDerived,sourceText,sourceComments,locationCandidateSource,locationCandidateConfidence,locationCandidateQuery,locationCandidateReason,locationCandidateOutsideArea,locationSearchCheckedAt,externalId,sourceUsername,notes\n";
  navigator.clipboard?.writeText(template);
  document.getElementById("csv-input").value = template;
}

function exportCsv() {
  const headers = [
    "id", "title", "category", "locationName", "lat", "lng", "roadGeometry", "roadDirection", "incidentDate", "locationStatus", "locationAskedAt", "locationAskedBy", "locationContactMethod", "locationAnsweredAt", "locationAnswerNote", "observedAt", "sourceType",
    "sourceUrl", "status", "severity", "passability", "passabilityMode", "passabilityCheckedAt", "photoStatus", "photoUrl", "photoPrivacy", "publicationStatus", "publicLocationPrecision",
    "hazardFlood", "hazardInland", "hazardRoad", "hazardLandslide", "assignedTo", "evidencePlatform", "evidenceQuery",
    "evidenceOperator", "evidenceCheckedAt", "evidenceRelativeTime", "observedAtDerived", "sourceText", "sourceComments", "evidenceOcrText",
    "locationCandidateSource", "locationCandidateConfidence", "locationCandidateQuery", "locationCandidateReason", "locationCandidateOutsideArea", "locationSearchCheckedAt",
    "externalId", "sourceUsername", "evidenceHasImage", "notes"
  ];
  const rows = records.map(record => headers.map(key => {
    if (key.startsWith("hazard")) {
      const flag = key.replace("hazard", "").toLowerCase();
      const normalized = flag === "flood" ? "flood" : flag === "inland" ? "inland" : flag === "road" ? "road" : "landslide";
      return csvCell(record.hazardFlags?.[normalized] ? "true" : "false");
    }
    if (key === "evidenceHasImage") return csvCell(record.evidenceImage ? "true" : "false");
    if (key === "roadGeometry") return csvCell(JSON.stringify(getRoadGeometry(record) || []));
    return csvCell(record[key] ?? "");
  }).join(","));
  downloadText(`inzai-disaster-records-${dateStamp()}.csv`, [headers.join(","), ...rows].join("\n"), "text/csv");
}

function exportGeoJson() {
  const geojson = {
    type: "FeatureCollection",
    name: "inzai_disaster_records",
    features: records.map(record => ({
      type: "Feature",
      geometry: getRoadGeometry(record) ? {
        type: "LineString",
        coordinates: getRoadGeometry(record).map(point => [point[1], point[0]])
      } : hasCoordinates(record) ? {
          type: "Point",
          coordinates: [Number(record.lng), Number(record.lat)]
        } : null,
      properties: {
        ...withoutLargeImage(record),
        alignment: deriveAlignment(record),
        riskHits: getRiskHits(record).join(", ")
      }
    }))
  };
  downloadText(`inzai-disaster-records-${dateStamp()}.geojson`, JSON.stringify(geojson, null, 2), "application/geo+json");
}

function withoutLargeImage(record) {
  const copy = { ...record };
  copy.evidenceHasImage = Boolean(copy.evidenceImage);
  delete copy.evidenceImage;
  return copy;
}

function loadDemoRecords() {
  if (records.some(record => record.id.startsWith("demo-"))) {
    alert("サンプルはすでに表示されています。");
    return;
  }
  records = [...records, ...demoRecords];
  selectedId = demoRecords[0].id;
  persistRecords();
  renderAll();
}

function clearFilters() {
  document.getElementById("keyword-filter").value = "";
  document.getElementById("photo-filter").value = "all";
  document.getElementById("passability-filter").value = "all";
  document.querySelectorAll("[data-status]").forEach(input => {
    input.checked = true;
  });
  renderAll();
}

function getFilteredRecords() {
  const keyword = document.getElementById("keyword-filter").value.trim().toLowerCase();
  const photoFilter = document.getElementById("photo-filter").value;
  const passabilityFilter = document.getElementById("passability-filter").value;
  const activeStatuses = new Set(
    Array.from(document.querySelectorAll("[data-status]"))
      .filter(input => input.checked)
      .map(input => input.dataset.status)
  );

  return records.filter(record => {
    if (PUBLIC_VIEW && record.publicationStatus !== "published") return false;
    if (!matchesIncidentDate(record)) return false;
    if (!activeStatuses.has(record.status)) return false;
    if (photoFilter !== "all" && record.photoStatus !== photoFilter) return false;
    if (!matchesPassabilityFilter(record, passabilityFilter)) return false;
    if (!keyword) return true;
    const haystack = [
      record.title,
      record.locationName,
      record.notes,
      record.assignedTo,
      record.evidenceOperator,
      record.sourceText,
      record.sourceComments,
      record.evidenceOcrText,
      record.sourceUsername,
      record.sourceUrl,
      categoryLabels[record.category],
      passabilityLabels[getPassability(record)],
      passabilityModeLabels[record.passabilityMode],
      sourceLabels[record.sourceType]
    ].join(" ").toLowerCase();
    return haystack.includes(keyword);
  });
}

function matchesIncidentDate(record) {
  if (document.getElementById("show-all-dates").checked) return true;
  const target = getFormValue("incident-date");
  if (!target) return true;
  return getRecordIncidentDate(record) === target;
}

function getRecordIncidentDate(record) {
  return extractLocalDate(record?.observedAt) ||
    String(record?.incidentDate || "") ||
    extractLocalDate(record?.evidenceCheckedAt) ||
    extractLocalDate(record?.passabilityCheckedAt) ||
    extractLocalDate(record?.locationAskedAt);
}

function extractLocalDate(value) {
  const text = String(value || "");
  const direct = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (direct) return direct[1];
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function getPassability(record) {
  if (record?.passability && passabilityLabels[record.passability]) return record.passability;
  return record?.category === "traffic" ? "closed" : "none";
}

function matchesPassabilityFilter(record, filter) {
  if (filter === "all") return true;
  const passability = getPassability(record);
  if (filter === "blocked") return passability === "closed" || passability === "impassable";
  return passability === filter;
}

function renderRecordDuplicateWarning() {
  const node = document.getElementById("record-duplicate-warning");
  const id = getFormValue("record-id");
  const candidate = {
    id,
    title: getFormValue("record-title"),
    locationName: getFormValue("record-location"),
    lat: parseOptionalNumber(getFormValue("record-lat")),
    lng: parseOptionalNumber(getFormValue("record-lng")),
    observedAt: getFormValue("record-observed-at"),
    sourceUrl: getFormValue("record-source-url")
  };
  renderDuplicateWarning(node, detectDuplicates(candidate, id));
}

function renderEvidenceDuplicateWarning() {
  const node = document.getElementById("evidence-duplicate-warning");
  const platform = getFormValue("evidence-platform");
  const query = getFormValue("evidence-query");
  const ocrText = getFormValue("evidence-ocr-text");
  const candidate = {
    title: `${platformLabels[platform] || platform}証跡: ${query || "検索結果"}`,
    sourceUrl: getFormValue("evidence-url"),
    observedAt: getFormValue("evidence-observed-at") || getFormValue("evidence-checked-at"),
    evidencePlatform: platform,
    evidenceQuery: query,
    evidenceOcrText: ocrText
  };
  renderDuplicateWarning(node, detectDuplicates(candidate));
}

function renderDuplicateWarning(node, duplicates) {
  if (!node) return;
  if (!duplicates.length) {
    node.hidden = true;
    node.innerHTML = "";
    return;
  }
  node.hidden = false;
  node.innerHTML = `
    <strong>重複候補 ${duplicates.length}件</strong>
    ${duplicates.slice(0, 3).map(item => `${escapeHtml(item.record.title)}（${escapeHtml(item.reason)}）`).join("<br>")}
  `;
}

function detectDuplicates(candidate, excludeId = "") {
  if (!candidate) return [];
  const candidateUrl = canonicalUrl(candidate.sourceUrl);
  const candidateText = normalizeForMatch(candidate.evidenceOcrText || candidate.sourceText || candidate.title);
  const candidateTime = parseTime(candidate.observedAt || candidate.evidenceCheckedAt);
  const matches = [];

  records.forEach(record => {
    if (record.id === excludeId) return;
    let reason = "";
    if (candidate.externalId && record.externalId && candidate.externalId === record.externalId) {
      reason = "投稿IDが一致";
    } else if (candidateUrl && candidateUrl === canonicalUrl(record.sourceUrl)) {
      reason = "根拠URLが一致";
    } else if (
      candidate.evidencePlatform &&
      candidate.evidenceQuery &&
      candidate.evidencePlatform === record.evidencePlatform &&
      normalizeForMatch(candidate.evidenceQuery) === normalizeForMatch(record.evidenceQuery) &&
      isWithinHours(candidateTime, parseTime(record.observedAt || record.evidenceCheckedAt), 24)
    ) {
      reason = "同じ検索語・24時間以内";
    } else if (
      candidateText.length >= 8 &&
      textSimilarity(candidateText, normalizeForMatch(record.evidenceOcrText || record.sourceText || record.title)) >= 0.72 &&
      isWithinHours(candidateTime, parseTime(record.observedAt || record.evidenceCheckedAt), 48)
    ) {
      reason = "本文・OCRが類似";
    } else if (
      Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng) &&
      Number.isFinite(Number(record.lat)) && Number.isFinite(Number(record.lng)) &&
      distanceMeters(candidate.lat, candidate.lng, Number(record.lat), Number(record.lng)) <= 150 &&
      textSimilarity(normalizeForMatch(candidate.title), normalizeForMatch(record.title)) >= 0.55 &&
      isWithinHours(candidateTime, parseTime(record.observedAt), 24)
    ) {
      reason = "近接地点・類似件名";
    }
    if (reason) matches.push({ record, reason });
  });
  return matches;
}

function confirmDuplicateRegistration(duplicates) {
  const summary = duplicates.slice(0, 3).map(item => `・${item.record.title}（${item.reason}）`).join("\n");
  return confirm(`重複候補が見つかりました。別情報として登録しますか。\n\n${summary}`);
}

function canonicalUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "igshid"].forEach(key => url.searchParams.delete(key));
    url.hash = "";
    return url.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return text.replace(/\/$/, "").toLowerCase();
  }
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeForMatch(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .slice(0, 500);
}

function textSimilarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftSet = bigrams(left);
  const rightSet = bigrams(right);
  if (!leftSet.size || !rightSet.size) return 0;
  let intersection = 0;
  leftSet.forEach(value => {
    if (rightSet.has(value)) intersection += 1;
  });
  return intersection / (leftSet.size + rightSet.size - intersection);
}

function bigrams(value) {
  const set = new Set();
  for (let index = 0; index < value.length - 1; index += 1) set.add(value.slice(index, index + 2));
  return set;
}

function parseTime(value) {
  const timestamp = Date.parse(String(value || ""));
  return Number.isFinite(timestamp) ? timestamp : null;
}

function isWithinHours(left, right, hours) {
  if (left === null || right === null) return false;
  return Math.abs(left - right) <= hours * 60 * 60 * 1000;
}

function parseOptionalNumber(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function hasCoordinates(record) {
  return record?.lat !== null && record?.lat !== "" && record?.lat !== undefined &&
    record?.lng !== null && record?.lng !== "" && record?.lng !== undefined &&
    Number.isFinite(Number(record.lat)) && Number.isFinite(Number(record.lng));
}

function parseRoadGeometry(value) {
  let source = value;
  if (typeof source === "string") {
    const text = source.trim();
    if (!text) return null;
    try {
      source = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(source)) return null;
  const points = source
    .map(point => Array.isArray(point) ? [Number(point[0]), Number(point[1])] : null)
    .filter(point => point && Number.isFinite(point[0]) && Number.isFinite(point[1]) && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180);
  return points.length >= 2 ? points : null;
}

function getRoadGeometry(record) {
  return parseRoadGeometry(record?.roadGeometry);
}

function getDisplayRoadGeometry(record) {
  const geometry = getRoadGeometry(record);
  if (!geometry) return null;
  if (!PUBLIC_VIEW) return geometry;
  const precision = record.publicLocationPrecision || "hidden";
  if (precision === "hidden") return null;
  if (precision === "approximate") {
    return geometry.map(point => [Number(point[0].toFixed(3)), Number(point[1].toFixed(3))]);
  }
  return geometry;
}

function roadGeometryCenter(geometry) {
  const points = parseRoadGeometry(geometry);
  if (!points) return null;
  const center = L.latLngBounds(points).getCenter();
  return { lat: center.lat, lng: center.lng };
}

function formatRoadDistance(geometry) {
  const points = parseRoadGeometry(geometry);
  if (!points) return "距離未設定";
  let meters = 0;
  for (let index = 1; index < points.length; index += 1) {
    meters += distanceMeters(points[index - 1][0], points[index - 1][1], points[index][0], points[index][1]);
  }
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)}km` : `${Math.max(1, Math.round(meters))}m`;
}

function getDisplayCoordinates(record) {
  if (!hasCoordinates(record)) return null;
  const lat = Number(record.lat);
  const lng = Number(record.lng);
  if (!PUBLIC_VIEW) return { lat, lng };
  const precision = record.publicLocationPrecision || "hidden";
  if (precision === "hidden") return null;
  if (precision === "approximate") {
    return { lat: Number(lat.toFixed(3)), lng: Number(lng.toFixed(3)) };
  }
  return { lat, lng };
}

function getLocationStatus(record) {
  if (record?.locationStatus && locationStatusLabels[record.locationStatus]) return record.locationStatus;
  return hasCoordinates(record) || getRoadGeometry(record) ? "pinned" : "unknown";
}

function locationStatusDisplayLabel(record) {
  const status = getLocationStatus(record);
  if (status === "pinned" && getRoadGeometry(record)) return "道路区間設定済";
  return locationStatusLabels[status] || status;
}

function deriveAlignment(record) {
  if (record.status === "resolved") return "resolved";
  const riskHits = getRiskHits(record);
  const hasReliableSignal = ["official", "staff", "citizen", "news"].includes(record.sourceType) || ["corroborated", "verified", "actioning"].includes(record.status);
  if (riskHits.length && ["verified", "actioning", "corroborated", "unconfirmed"].includes(record.status)) return "expected";
  if (!riskHits.length && hasReliableSignal) return "unexpected";
  if (!riskHits.length && record.sourceType === "sns") return "uncertain";
  return riskHits.length ? "highRisk" : "uncertain";
}

function getRiskHits(record) {
  const hits = [];
  if (record.hazardFlags?.flood) hits.push("洪水");
  if (record.hazardFlags?.inland) hits.push("内水");
  if (record.hazardFlags?.landslide) hits.push("土砂");
  const nearRoad = hasCoordinates(record) && roadFloodSites.some(site => site.precise && distanceMeters(record.lat, record.lng, site.lat, site.lng) <= 220);
  if (record.hazardFlags?.road || nearRoad) hits.push("道路冠水注意箇所");
  return [...new Set(hits)];
}

function markerColor(record, alignment) {
  const passability = getPassability(record);
  if (passability === "closed" || passability === "impassable") return "#b8322c";
  if (passability === "restricted") return "#c96321";
  if (passability === "reopened") return "#24745a";
  if (passability === "passed") return "#2365a8";
  if (record.status === "resolved") return "#6b737a";
  if (record.status === "verified" || record.status === "actioning") return "#b8322c";
  if (record.status === "corroborated") return "#c96321";
  if (alignment === "highRisk") return "#2365a8";
  if (alignment === "unexpected") return "#7050a8";
  return "#a77708";
}

function badgeColor(status) {
  if (status === "verified" || status === "actioning") return "red";
  if (status === "corroborated") return "orange";
  if (status === "resolved") return "green";
  return "yellow";
}

function alignmentColor(alignment) {
  if (alignment === "expected") return "blue";
  if (alignment === "unexpected") return "purple";
  if (alignment === "highRisk") return "blue";
  if (alignment === "resolved") return "green";
  return "yellow";
}

function photoBadgeColor(status) {
  if (status === "official-verified") return "green";
  if (status === "has-photo") return "blue";
  if (status === "unavailable") return "purple";
  return "yellow";
}

function passabilityBadgeColor(passability) {
  if (passability === "closed" || passability === "impassable") return "red";
  if (passability === "restricted") return "orange";
  if (passability === "reopened") return "green";
  if (passability === "passed") return "blue";
  return "yellow";
}

function distanceMeters(lat1, lng1, lat2, lng2) {
  const radius = 6371000;
  const toRad = value => (Number(value) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function loadRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function persistRecords() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    notifyHost();
    queueSharedRecordsSync();
  } catch {
    alert("ブラウザのローカル保存容量を超えました。証跡画像を切り出しDLしてから、画像なしでCSV/GeoJSON管理してください。");
  }
}

function queueSharedRecordsSync() {
  const endpoint = String(APP_CONFIG.sharedRecordsEndpoint || "").trim();
  const permissions = window.CBIDisasterOperator?.permissions || {};
  if (!endpoint || !(permissions.canEdit || permissions.canCreate)) return;
  clearTimeout(sharedRecordsSyncTimer);
  sharedRecordsSyncTimer = setTimeout(async () => {
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appVersion: APP_CONFIG.appVersion || "", records })
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      document.getElementById("map-status").textContent = "共有台帳へ保存しました。";
    } catch (error) {
      document.getElementById("map-status").textContent = `端末には保存しましたが、共有台帳へ送信できませんでした（${error?.message || "接続エラー"}）。`;
      appendSystemWorkLog("自主防災組織 共有台帳", "blocked", "共有台帳への保存に失敗しました。", "認証状態とCBI連携APIを確認する");
    }
  }, 600);
}

function appendSystemWorkLog(feature, status, summary, nextAction) {
  try {
    const current = JSON.parse(localStorage.getItem(WORK_LOG_KEY) || "[]");
    const now = new Date();
    const duplicate = current.some(item =>
      item.feature === feature &&
      item.summary === summary &&
      now.getTime() - new Date(item.loggedAt).getTime() < 30 * 60 * 1000
    );
    if (duplicate) return;
    current.unshift({
      id: `work-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      feature,
      status,
      owner: "",
      loggedAt: now.toISOString(),
      summary,
      nextAction,
      referenceUrl: "",
      origin: "system"
    });
    localStorage.setItem(WORK_LOG_KEY, JSON.stringify(current.slice(0, 500)));
  } catch {}
}

function notifyHost() {
  if (window.parent === window) return;
  const targetOrigin = String(APP_CONFIG.hostOrigin || window.location.origin);
  window.parent.postMessage({
    type: "cbi:disaster-map:records-changed",
    count: records.length,
    selectedId,
    updatedAt: new Date().toISOString()
  }, targetOrigin);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && inQuotes && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell);
      if (row.some(value => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  if (row.some(value => value.trim() !== "")) rows.push(row);
  const headers = rows.shift()?.map(value => value.trim()) || [];
  return rows.map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] || ""])));
}

function downloadText(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function csvCell(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10).replaceAll("-", "");
}

// 日本時間の今日（YYYY-MM-DD）。対象日の既定値に使う。
// UTC基準の toISOString だと日本の早朝に前日になってしまうため、必ずJSTで求める
function todayJst() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
}

function nowLocalInput() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function incidentDateTimeInput() {
  const now = nowLocalInput();
  const incidentDate = getFormValue("incident-date");
  return incidentDate ? `${incidentDate}${now.slice(10)}` : now;
}

function toDateTimeLocal(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function truncateText(value, maxLength) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function formatDateTime(value) {
  if (!value) return "-";
  return value.replace("T", " ");
}

function setFormValue(id, value) {
  document.getElementById(id).value = value ?? "";
}

function getFormValue(id) {
  return document.getElementById(id).value.trim();
}

function toBool(value) {
  return ["true", "1", "yes", "y", "該当", "あり"].includes(String(value || "").trim().toLowerCase());
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll("`", "&#096;");
}

// ============================================================
// ⚡ 停電の円表示（2026-09-22・東京電力パワーグリッドの許可待ち）
// 地区（丁目・大字）の代表点に、停電軒数に応じた大きさの円を置く。数値は東電の発表どおり（加工しない）。
// 2026-09-30 東電PGの了承（4条件）で公開：CiDAO /api/disaster/teiden（config.js の teidenEndpoint）が
//    印西市の XML を10分に1回以下で取って配る。⛔ 利用者が「⚡ 停電」を押す（層 teiden を ON にする）まで取りに行かない
//    （約束「停電の表示を選んだときだけ取得」）。ON の間だけ10分ごとに取り直す。見本は ?teiden=demo（teiden-sample.json）。
// 形：{ sample, fetchedAt, updatedAt, source:{name,url}, areas:[{city, district, households, display?, occurredAt?, restoreEta?, lat?, lon?}] }
// 軒数の文字は東電の画面と同じ（10未満は「10軒未満」、それ以外は「約N軒」）。発生時刻・復旧見込みは東電の掲載があるときだけ出す。
// ============================================================
const TEIDEN_POINT_CACHE_KEY = "cbi-disaster-teiden-points-v1";
const teidenRenderer = L.svg({ pane: "teidenPane" });
const teidenLayer = L.layerGroup();
const teidenMode = new URLSearchParams(window.location.search).get("teiden") === "demo"
  ? "demo"
  : (String(APP_CONFIG.teidenEndpoint || "").trim() ? "live" : "");

let teidenTimer = null;
let teidenNoticeTimer = null;

// 地図の上の帯（#map-status）に数秒だけ出して消す。ほかの処理が帯を書き換えていたら消さない
function flashTeidenNotice(text) {
  const node = document.getElementById("map-status");
  if (!node) return;
  node.textContent = text;
  clearTimeout(teidenNoticeTimer);
  teidenNoticeTimer = setTimeout(() => { if (node.textContent === text) node.textContent = ""; }, 6000);
}

function teidenDisplay(area) {
  if (area.display) return String(area.display);
  const n = Number(area.households) || 0;
  return n < 10 ? "10軒未満" : `約${n.toLocaleString()}軒`;
}

function setTeidenStatus(text) {
  const el = document.getElementById("teiden-status");
  if (el) el.textContent = text;
}

function teidenRadius(households) {
  return 5 + Math.sqrt(Math.max(0, Number(households) || 0)) * 0.45;
}

// 地区の代表点。データに無ければ国土地理院の住所検索で引き、この端末に覚える
async function teidenPoint(area) {
  if (Number.isFinite(Number(area.lat)) && Number.isFinite(Number(area.lon))) return { lat: Number(area.lat), lon: Number(area.lon) };
  const query = `千葉県${area.city || ""}${area.district || ""}`;
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(TEIDEN_POINT_CACHE_KEY) || "{}") || {}; } catch {}
  if (cache[query]) return cache[query];
  // 1件の検索が返らなくても、ほかの地区の円は出す（8秒で諦める）
  const point = await Promise.race([
    geocodeCity(query).catch(() => null),
    new Promise(resolve => setTimeout(() => resolve(null), 8000))
  ]);
  if (point) {
    cache[query] = point;
    try { localStorage.setItem(TEIDEN_POINT_CACHE_KEY, JSON.stringify(cache)); } catch {}
  }
  return point;
}

async function refreshTeidenLayer(options = {}) {
  if (!teidenMode) return;
  const url = teidenMode === "demo" ? "teiden-sample.json" : String(APP_CONFIG.teidenEndpoint).trim();
  let data;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch (error) {
    // 取れないときは古い円を消す（前の停電が続いているように見せない）
    teidenLayer.clearLayers();
    setTeidenStatus("停電情報を読み込めませんでした。下の東京電力のページで確認してください");
    if (options.notify) flashTeidenNotice("⚡ 停電情報を読み込めませんでした。東京電力パワーグリッドのページで確認してください");
    return;
  }
  const sample = Boolean(data.sample) || teidenMode === "demo";
  // 出典は「東京電力パワーグリッド株式会社」と書く（2026-09-28 東電PGの回答の条件）
  const sourceName = data.source?.name || "東京電力パワーグリッド株式会社「停電情報」";
  const sourceUrl = data.source?.url || "https://teideninfo.tepco.co.jp/flash/12000000000.html";
  const fetchedAt = data.fetchedAt ? formatDateTime(toDateTimeLocal(new Date(data.fetchedAt).toISOString())) : "";
  const updatedAt = data.updatedAt ? formatDateTime(toDateTimeLocal(new Date(data.updatedAt).toISOString())) : "";
  const areas = Array.isArray(data.areas) ? data.areas.filter(a => Number(a.households) > 0) : [];
  const points = await Promise.all(areas.map(teidenPoint));
  teidenLayer.clearLayers();
  const updatedText = updatedAt ? `東京電力の更新 ${updatedAt}` : "";
  setTeidenStatus(areas.length
    ? `印西市内 ${areas.length}地区で停電${sample ? "（見本）" : ""}${updatedText ? `・${updatedText}` : ""}`
    : `いま印西市内で発表されている停電はありません${updatedText ? `（${updatedText}）` : ""}`);
  if (options.notify) {
    flashTeidenNotice(areas.length
      ? `⚡ 印西市内 ${areas.length}地区で停電${sample ? "（見本）" : ""}。円を押すと軒数が出ます（出典：東京電力パワーグリッド株式会社）`
      : `⚡ 印西市内で発表されている停電はありません${updatedAt ? `（東京電力パワーグリッド株式会社・${updatedAt}更新）` : ""}。発表に出ない停電もあります`);
  }
  areas.forEach((area, index) => {
    const point = points[index];
    if (!point) return; // 代表点が引けない地区は描かない（違う場所に置かない）
    const n = Number(area.households);
    const r = teidenRadius(n);
    const name = `${area.city && area.city !== "印西市" ? area.city : ""}${area.district || ""}`;
    L.circleMarker([point.lat, point.lon], {
      renderer: teidenRenderer, pane: "teidenPane",
      radius: r, color: "#a05a00", weight: 1.5, fillColor: "#f0a020", fillOpacity: 0.55
    }).bindPopup(`
      <div class="teiden-popup">
        <strong>⚡ ${escapeHtml(name)}の停電${sample ? "（見本・架空の数値）" : ""}</strong>
        <div class="teiden-popup-n">${escapeHtml(teidenDisplay(area))}</div>
        ${area.occurredAt || area.restoreEta ? `<div>${area.occurredAt ? `発生：${escapeHtml(area.occurredAt)}` : ""}${area.occurredAt && area.restoreEta ? "／" : ""}${area.restoreEta ? `復旧見込み：${escapeHtml(area.restoreEta)}` : ""}</div>` : ""}
        <div class="teiden-popup-note">円の位置は地区の代表点で、停電の範囲そのものではありません。</div>
        <div class="teiden-popup-note">出典：<a href="${escapeAttribute(sourceUrl)}" target="_blank" rel="noreferrer">${escapeHtml(sourceName)} ↗</a>${updatedAt ? `（東京電力の更新 ${escapeHtml(updatedAt)}）` : fetchedAt ? `（${escapeHtml(fetchedAt)}取得）` : ""}${sample ? "。この表示は見本で、実際の停電ではありません。" : ""}</div>
      </div>`).addTo(teidenLayer);
    L.marker([point.lat, point.lon], {
      pane: "teidenPane", interactive: false,
      icon: L.divIcon({ className: "", iconAnchor: [-r - 3, 9], html: `<span class="teiden-label">${escapeHtml(name)} ${escapeHtml(teidenDisplay(area))}${sample ? "（見本）" : ""}</span>` })
    }).addTo(teidenLayer);
  });
}

// 層 teiden の ON/OFF（toggleOverlay から呼ぶ）。ON にしたときだけ取りに行き、ON の間だけ10分ごとに取り直す
function setTeidenLayer(checked) {
  clearInterval(teidenTimer);
  teidenTimer = null;
  if (!checked) {
    map.removeLayer(teidenLayer);
    setTeidenStatus("ONにすると読み込みます");
    return;
  }
  if (!teidenMode) {
    setTeidenStatus("停電情報の表示は準備中です");
    return;
  }
  teidenLayer.addTo(map);
  setTeidenStatus("読み込み中…");
  refreshTeidenLayer({ notify: true });
  teidenTimer = setInterval(refreshTeidenLayer, 10 * 60 * 1000);
}

// ============================================================
// 🏠 この場所は想定区域に入っているか（2026-09-24）
// 調査（保管庫 cidao/2026-09-24_冠水MAPの改善_住民ニーズと先行事例の調査.md）でいちばん効くと分かった機能。
// 内閣府の調査では、自宅がリスク区域内だと認識していた人の避難率は4割強、認識していない人は1〜2割。
// 一方で「自宅が区域に入っているか知らなかった」人が52%いる（国土交通省の資料）。
// ⚠ 判定は公式ハザードのタイルの色を読んでいるだけで、CBIの独自判断は足していない。
// ⚠ 色が付いていない＝安全ではない（2026年8月の千葉豪雨では浸水報告の55.7%が想定区域の外だった）。
// ============================================================
const HAZARD_CHECK_LAYERS = [
  {
    key: "flood", label: "洪水（想定最大規模）", z: 16,
    url: "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png",
    // 国交省の統一凡例（浸水深）。実際のタイルから採った色で照合する
    colors: [
      { rgb: [247, 245, 169], text: "0.5m未満（床下まで）" },
      { rgb: [255, 216, 192], text: "0.5〜3m（1階が浸かる高さ）" },
      { rgb: [255, 183, 183], text: "3〜5m（2階が浸かる高さ）" },
      { rgb: [255, 145, 145], text: "5〜10m（3階以上まで）" },
      { rgb: [242, 133, 201], text: "10〜20m" },
      { rgb: [220, 122, 220], text: "20m以上" }
    ]
  },
  {
    key: "inland", label: "内水（雨水が流れきらない浸水）", z: 16,
    url: "https://disaportaldata.gsi.go.jp/raster/02_naisui_data/{z}/{x}/{y}.png",
    colors: [
      { rgb: [247, 245, 169], text: "0.5m未満" },
      { rgb: [255, 216, 192], text: "0.5〜3m" },
      { rgb: [255, 183, 183], text: "3〜5m" },
      { rgb: [255, 145, 145], text: "5m以上" }
    ]
  },
  {
    key: "kaoku", label: "家屋倒壊等氾濫想定区域（氾濫流）", z: 16,
    url: "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_kaokutoukai_hanran_data/{z}/{x}/{y}.png",
    colors: [{ rgb: [255, 153, 0], text: "区域内（木造家屋が倒れるおそれ）" }]
  },
  {
    key: "dosha", label: "土砂災害（急傾斜地の崩壊）", z: 16,
    url: "https://disaportaldata.gsi.go.jp/raster/05_kyukeishakeikaikuiki/{z}/{x}/{y}.png",
    colors: [
      { rgb: [250, 230, 0], text: "警戒区域（イエロー）" },
      { rgb: [250, 40, 0], text: "特別警戒区域（レッド）" }
    ]
  }
];

const hazardTileCache = new Map();
let hazardPickMarker = null;
let hazardPickMode = false;

function hazardTile(url, z, x, y) {
  const key = url + "/" + z + "/" + x + "/" + y;
  if (!hazardTileCache.has(key)) {
    hazardTileCache.set(key, new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 256; canvas.height = 256;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0);
          resolve(ctx.getImageData(0, 0, 256, 256).data);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null); // そこに想定が無ければタイル自体が無い（404）
      img.src = url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
    }));
  }
  return hazardTileCache.get(key);
}

// 1地点の色を読み、いちばん近い凡例の色に当てる（色が無ければ null）
async function hazardAtPoint(layer, lat, lon) {
  const n = 2 ** layer.z;
  const fx = (lon + 180) / 360 * n;
  const rad = lat * Math.PI / 180;
  const fy = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n;
  const data = await hazardTile(layer.url, layer.z, Math.floor(fx), Math.floor(fy));
  if (!data) return null;
  const px = Math.min(255, Math.max(0, Math.floor((fx % 1) * 256)));
  const py = Math.min(255, Math.max(0, Math.floor((fy % 1) * 256)));
  const i = (py * 256 + px) * 4;
  const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
  if (a < 40) return null; // 透明＝区域の外
  let best = null;
  layer.colors.forEach(c => {
    const d = Math.abs(c.rgb[0] - r) + Math.abs(c.rgb[1] - g) + Math.abs(c.rgb[2] - b);
    if (!best || d < best.d) best = { d: d, text: c.text };
  });
  return best && best.d <= 120 ? best.text : "区域内（色の区分は判別できませんでした）";
}

async function hazardCheckAt(lat, lon) {
  return Promise.all(HAZARD_CHECK_LAYERS.map(async layer => ({
    label: layer.label,
    hit: await hazardAtPoint(layer, lat, lon)
  })));
}

function setHazardResult(html) {
  const node = document.getElementById("hazard-result");
  if (node) node.innerHTML = html;
}

function setHazardPickMode(on) {
  hazardPickMode = on;
  document.getElementById("legend-hazard")?.setAttribute("aria-pressed", String(on));
  const panel = document.getElementById("hazard-panel");
  if (panel) panel.hidden = !on;
  if (on) {
    document.getElementById("range-panel")?.setAttribute("hidden", "");
    document.getElementById("rain-panel")?.setAttribute("hidden", "");
    document.getElementById("place-panel")?.setAttribute("hidden", "");
    setHazardResult('<p class="hazard-hint">調べたい場所を地図でタップしてください（自宅・職場・通り道など）。住所でも探せます。</p>');
  } else {
    // 閉じたら 🏠 の印も消す（2026-09-24：印だけ地図に残って消せないという指摘）
    if (hazardPickMarker) { map.removeLayer(hazardPickMarker); hazardPickMarker = null; }
    setHazardResult("");
    const input = document.getElementById("hazard-search-input");
    if (input) input.value = "";
  }
}

function hazardPinIcon() {
  return L.divIcon({ className: "", html: '<div class="hazard-pin" aria-hidden="true">🏠</div>', iconSize: [28, 28], iconAnchor: [14, 26] });
}

async function showHazardCheck(lat, lon, placeLabel) {
  setHazardResult('<p class="hazard-hint">公式の想定を確認しています…</p>');
  const where = placeLabel ? escapeHtml(placeLabel) : "緯度 " + lat.toFixed(5) + "／経度 " + lon.toFixed(5);
  try {
    const results = await hazardCheckAt(lat, lon);
    const hits = results.filter(r => r.hit);
    const rows = results.map(r =>
      '<li class="' + (r.hit ? "is-hit" : "is-none") + '"><strong>' + escapeHtml(r.label) + "</strong>：" +
      (r.hit ? escapeHtml(r.hit) : "この地点に色は付いていません") + "</li>").join("");
    const head = hits.length
      ? '<p class="hazard-verdict is-hit">この場所は <strong>' + hits.length + "件の想定区域に入っています</strong></p>"
      : '<p class="hazard-verdict is-none">この場所には、公式の想定の色が付いていません</p>';
    setHazardResult(
      head +
      '<p class="hazard-where">' + where + "</p>" +
      '<ul class="hazard-list">' + rows + "</ul>" +
      '<p class="hazard-note">⚠ <strong>色が付いていない＝安全ではありません。</strong>2026年8月の千葉豪雨では、浸水の報告の55.7%が想定区域の外でした（ウェザーニュース調べ）。雨水が流れきらずに道路や低い土地が浸かることがあります。</p>' +
      '<p class="hazard-note">出典：ハザードマップポータル（国土地理院・国土交通省）の公開データを、この画面が読み取って判定しています。避難の判断は市の避難情報に従ってください。</p>'
    );
  } catch (error) {
    setHazardResult('<p class="hazard-hint is-error">確認できませんでした（' + escapeHtml((error && error.message) || "接続エラー") + "）。時間をおいて試してください。</p>");
  }
}

function initHazardCheck() {
  const chip = document.getElementById("legend-hazard");
  if (!chip) return;
  chip.addEventListener("click", () => setHazardPickMode(!hazardPickMode));
  document.getElementById("hazard-close")?.addEventListener("click", () => setHazardPickMode(false));
  // 地図のタップで判定（記録の入力中・地点指定中は邪魔しない）
  map.on("click", event => {
    if (!hazardPickMode) return;
    if ((typeof citizenRoadDraft !== "undefined" && citizenRoadDraft && citizenRoadDraft.active) || roadDrawingMode || locationPickRecordId) return;
    if (hazardPickMarker) map.removeLayer(hazardPickMarker);
    hazardPickMarker = L.marker(event.latlng, { icon: hazardPinIcon() }).addTo(map);
    showHazardCheck(event.latlng.lat, event.latlng.lng, "");
  });
  document.getElementById("hazard-search-form")?.addEventListener("submit", async event => {
    event.preventDefault();
    const q = String(document.getElementById("hazard-search-input")?.value || "").trim();
    if (!q) return;
    setHazardResult('<p class="hazard-hint">住所を探しています…</p>');
    try {
      const response = await fetch(PLACE_SEARCH_URL + encodeURIComponent(q));
      const rows = await response.json();
      const hit = Array.isArray(rows) ? rows[0] : null;
      const point = hit && hit.geometry && hit.geometry.coordinates;
      if (!point) {
        setHazardResult('<p class="hazard-hint is-error">その住所は見つかりませんでした。地図をタップしても調べられます。</p>');
        return;
      }
      const lon = Number(point[0]), lat = Number(point[1]);
      map.setView([lat, lon], Math.max(map.getZoom(), 16), { animate: false });
      if (hazardPickMarker) map.removeLayer(hazardPickMarker);
      hazardPickMarker = L.marker([lat, lon], { icon: hazardPinIcon() }).addTo(map);
      showHazardCheck(lat, lon, (hit.properties && hit.properties.title) || q);
    } catch (error) {
      setHazardResult('<p class="hazard-hint is-error">住所を探せませんでした（' + escapeHtml((error && error.message) || "接続エラー") + "）</p>");
    }
  });
}

// ============================================================
// 🌍 全国の地震：震源から広がる波紋と、過去の地震の早送り再生（2026-10-02 事業主指示）
// - 層「地震の震源（quakes）」を ON にすると、最新の地震の震源で波紋（3本の輪）が繰り返し広がる。
//   輪の大きさはマグニチュード、色は最大震度（震度が無いときはマグニチュード）。
// - 右上の「🌍 全国の地震」の枠で期間を選ぶと、その期間の地震を発生順に早送りで再生する。
//   仮想の時計が進み、発生時刻を通過した地震がその場で波紋を出し、小さな点として残る。
// - 期間のデータ：直近1か月は気象庁 list.json（すでに読んでいる分）。それより前は
//   P2P地震情報 API（気象庁の発表を転載・日付指定可）。P2P が落ちていたら気象庁の分だけで続ける。
// - 輪・点は専用ペイン（quakeWavePane・クリックを通す）に SVG で描く。preferCanvas のままだと
//   canvas の層がクリックを吸うため（CLAUDE_HANDOFF.md の注意どおり）。
// - 層を OFF にすると波紋・再生・枠を片付け、ON にしたときの地図の位置へ戻す。
var quakeWaveReady = false;
const JAPAN_BOUNDS = L.latLngBounds([24.0, 122.5], [45.8, 149.0]);
map.createPane("quakeWavePane");
map.getPane("quakeWavePane").style.zIndex = 470;
map.getPane("quakeWavePane").style.pointerEvents = "none";
map.createPane("quakePlayPane");
map.getPane("quakePlayPane").style.zIndex = 468;
const quakeWaveRenderer = L.svg({ pane: "quakeWavePane" });
const quakePlayRenderer = L.svg({ pane: "quakePlayPane" });
const quakeWaveLayer = L.layerGroup();   // 波紋の輪
const quakePlayLayer = L.layerGroup();   // 再生で残す点
const QUAKE_WAVE_RINGS = 3;
const QUAKE_WAVE_MAX = 80;               // 同時に動かす波紋の上限（早送りで重なりすぎないように）
const QUAKE_SPEEDS = [
  { key: "1h", label: "1時間／秒", msPerSec: 3600 * 1000 },
  { key: "6h", label: "6時間／秒", msPerSec: 6 * 3600 * 1000 },
  { key: "1d", label: "1日／秒", msPerSec: 24 * 3600 * 1000 },
  { key: "1w", label: "1週間／秒", msPerSec: 7 * 24 * 3600 * 1000 }
];
const quakeWaves = [];
let quakeWaveRaf = null;
let quakeLiveWave = null;
let quakePrevView = null;
const quakePlayback = {
  active: false, playing: false, events: [], from: 0, to: 0, now: 0, cursor: 0,
  lastTick: 0, raf: null, token: 0, speed: QUAKE_SPEEDS[2].msPerSec, source: "", lastEvent: null, scrubbing: false,
  loading: false, loadedUntil: 0, // 月ごとの読み込みがどこまで届いたか（再生はここより先へ進まない）
  allEvents: [], minRank: 0, inzaiOnly: false, lastDot: null // allEvents＝読み込んだ全件。events＝震度のしぼり込み後（minRank 以上）
};

// ピンの数値ラベル（公開されている M と最大震度だけ。どちらも無ければ空）
function quakeLabelText(event) {
  const parts = [];
  if (event.mag) parts.push(`M${event.mag}`);
  if (event.maxi) parts.push(`震度${intensityLabel(event.maxi)}`);
  return parts.join(" ");
}

// ---- 震度1の「実測」の範囲（2026-10-02 事業主指示「観測点の座標表を使って本当の震度1の範囲を描いて」） ----
// 震度1以上を観測した観測点の座標から、震央から最も遠い観測点までの距離（＝輪の広がり）と外周（凸包）を求める。
// 座標の出どころ：①気象庁の地震ごとの詳細JSON（IntensityStation.latlon・直近1か月の地震）
// ②P2P地震情報の観測点名を quake-stations.json（気象庁 震度観測点一覧を元にした4360地点）で引く（過去の再生）
// ---- 印西市が波紋の範囲に入るときの大きな震度表示（2026-10-02 事業主指示） ----
// 判定：市内に震度の記録がある／震央から印西市までの距離が「震度1以上の最も遠い観測点までの距離」以内。
// 記録が無く範囲内だけなら「震度1未満」と出す（市内の観測点が震度1に届かなかった、の意味）
const INZAI_CENTER = { lat: 35.805, lng: 140.15 };
let quakeInzaiMarker = null;

function quakeCoversInzai(event) {
  if (!event) return false;
  if (event.inzaiIntensity) return true;
  if (Number.isFinite(event.feltKm) && event.position) return quakeDistanceKm(event.position, INZAI_CENTER) <= event.feltKm;
  return false;
}

function hideQuakeInzaiBadge() {
  if (quakeInzaiMarker) { quakeWaveLayer.removeLayer(quakeInzaiMarker); quakeInzaiMarker = null; }
}

function showQuakeInzaiBadge(event) {
  hideQuakeInzaiBadge();
  if (!quakeCoversInzai(event)) return;
  const rank = intensityRank(event.inzaiIntensity);
  const color = rank > 0 ? quakeColor(rank) : "#55637a";
  const intText = event.inzaiIntensity ? `震度${intensityLabel(event.inzaiIntensity)}` : "震度1未満";
  const atMs = event.atMs ?? new Date(event.at).getTime();
  const html = `<div class="quake-inzai-badge${rank >= 4 ? " is-strong" : ""}" style="border-color:${color}"><span class="qi-city">印西市</span><span class="qi-int" style="color:${color}">${escapeHtml(intText)}</span><span class="qi-sub">${escapeHtml(formatQuakeClock(atMs))} ${escapeHtml(event.name || "")}${event.inzaiIntensity ? "" : "（市内の観測点は震度1未満）"}</span></div>`;
  quakeInzaiMarker = L.marker([INZAI_CENTER.lat, INZAI_CENTER.lng], {
    pane: "quakeWavePane", interactive: false, keyboard: false,
    // 札は印西市の点の右横に出す（点の上に置くと震源の波紋や数値ラベルを隠すため）。左辺の▶が点を指す
    icon: L.divIcon({ className: "quake-inzai-icon", html, iconSize: [190, 74], iconAnchor: [-14, 37] })
  });
  quakeWaveLayer.addLayer(quakeInzaiMarker);
}

// つまみ移動の後：今の時刻までで印西市に届いた最後の地震の札を出す
function refreshQuakeInzaiBadgeForPlayback() {
  for (let i = quakePlayback.cursor - 1; i >= 0; i -= 1) {
    const e = quakePlayback.events[i];
    if (quakeCoversInzai(e)) { showQuakeInzaiBadge(e); return; }
  }
  hideQuakeInzaiBadge();
}

let quakeStationsPromise = null;
function ensureQuakeStations() {
  if (!quakeStationsPromise) {
    quakeStationsPromise = fetch("./quake-stations.json?v=20261002a", { cache: "force-cache" })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(d => d?.stations || {})
      .catch(error => { console.warn("観測点の座標表を読めません", error); quakeStationsPromise = null; return {}; });
  }
  return quakeStationsPromise;
}

function quakeDistanceKm(a, b) {
  const R = 6371, toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad, dLng = (b.lng - a.lng) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 凸包（Andrew の単調鎖）。点は {lat,lng}。見た目用なので平面として扱う
function quakeConvexHull(points) {
  const pts = points.map(p => [p.lng, p.lat]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts.map(p => [p[1], p[0]]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i -= 1) { const p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  return lower.slice(0, -1).concat(upper.slice(0, -1)).map(p => [p[1], p[0]]);
}

// 震度1以上の観測点 [{lat,lng}] → { km: 最も遠い観測点までの距離, hull: 外周, count }
function quakeFeltFromStations(epicenter, stations) {
  const valid = stations.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  if (!valid.length) return null;
  const km = Math.max(...valid.map(s => quakeDistanceKm(epicenter, s)));
  return { km: Math.max(km, 3), hull: quakeConvexHull(valid), count: valid.length };
}

function quakeApplyFelt(event, felt) {
  if (!felt) return;
  event.feltKm = felt.km;
  event.feltCount = felt.count;
  event.feltHull = felt.hull;
  quakeWaveUpdateFelt(event);
  // 範囲が分かった時点で印西市が入っていれば札を出す（最新の地震、または再生中の直前の地震）
  const isLive = !quakePlayback.active && map.hasLayer(quakeWaveLayer) && event === quakeEvents[0];
  const isLast = quakePlayback.active && event === quakePlayback.lastEvent;
  if ((isLive || isLast) && quakeCoversInzai(event)) showQuakeInzaiBadge(event);
}

// 気象庁の詳細JSONから観測点（震度1以上・座標つき）を読む。同じ地震は1回だけ取りに行く
const quakeDetailCache = new Map();
function fetchQuakeFelt(event) {
  if (!event?.json) return Promise.resolve(null);
  if (Number.isFinite(event.feltKm)) return Promise.resolve({ km: event.feltKm, hull: event.feltHull || [], count: event.feltCount || 0 });
  if (!quakeDetailCache.has(event.json)) {
    const base = String(APP_CONFIG.earthquakeDetailBase || "https://www.jma.go.jp/bosai/quake/data/");
    const p = fetch(`${base}${event.json}`, { cache: "force-cache" })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(det => {
        const stations = [];
        (det?.Body?.Intensity?.Observation?.Pref || []).forEach(pref => (pref.Area || []).forEach(area => (area.City || []).forEach(city => (city.IntensityStation || []).forEach(st => {
          const text = String(st.Int || "");
          // 「震度５弱以上未入電」も震度1以上の観測として数える
          if ((intensityRank(text) >= 1 || text.includes("未入電")) && st.latlon) stations.push({ lat: Number(st.latlon.lat), lng: Number(st.latlon.lon) });
        }))));
        return quakeFeltFromStations(event.position, stations);
      })
      .catch(error => { console.warn("気象庁 詳細JSON を読めません", event.json, error); quakeDetailCache.delete(event.json); return null; });
    quakeDetailCache.set(event.json, p);
  }
  return quakeDetailCache.get(event.json).then(felt => { quakeApplyFelt(event, felt); return felt; });
}

// P2P の観測点名 → 座標表 → 実測の範囲
function quakeFeltFromNames(event, names, table) {
  const stations = (names || []).map(n => table[n]).filter(Boolean).map(c => ({ lat: c[0], lng: c[1] }));
  const felt = quakeFeltFromStations(event.position, stations);
  if (felt) { event.feltKm = felt.km; event.feltCount = felt.count; }
}

// 動いている波紋に実測の範囲を反映する（詳細JSONが後から届いたとき）
function quakeWaveUpdateFelt(event) {
  if (!Number.isFinite(event?.feltKm)) return;
  quakeWaves.forEach(w => { if (w.event === event) w.maxMeters = event.feltKm * 1000; });
}

// 震度1が観測されるおよその範囲（震央からの距離 km）。P2P地震情報の観測点（2026-08〜10・322件）で
// 「震度1以上が出た最も遠い県庁所在地までの距離」を M で回帰した式（log10 R = 0.326 M + 0.83）。
// 深さ60kmより深い地震は残差が +0.1（約1.25倍）だったので掛けている。推定であって観測値ではない
function quakeFeltRadiusKm(mag, depthKm) {
  const m = Number(mag);
  if (!Number.isFinite(m)) return null;
  let r = Math.pow(10, 0.326 * m + 0.83);
  if (Number.isFinite(Number(depthKm)) && Number(depthKm) > 60) r *= 1.25;
  return Math.max(10, Math.min(1500, r));
}

// その緯度・ズームでの 1px あたりの長さ（m）
function quakeMetersPerPixel(lat) {
  return 40075016.686 * Math.cos(lat * Math.PI / 180) / (256 * Math.pow(2, map.getZoom()));
}

function quakeMagRadius(mag) {
  const m = Number(mag);
  if (!Number.isFinite(m)) return 22;
  if (m >= 7) return 90;
  if (m >= 6) return 70;
  if (m >= 5) return 52;
  if (m >= 4) return 38;
  if (m >= 3) return 26;
  return 18;
}

function quakeWaveColor(event) {
  const rank = intensityRank(event.maxi);
  if (rank > 0) return quakeColor(rank);
  const m = Number(event.mag);
  if (m >= 5) return "#dc2626";
  if (m >= 4) return "#ea580c";
  if (m >= 3) return "#d97706";
  return "#0f766e";
}

function addQuakeWave(event, options) {
  const pos = event.position;
  if (!pos) return null;
  if (quakeWaves.length >= QUAKE_WAVE_MAX) removeQuakeWave(quakeWaves.find(w => !w.loop) || quakeWaves[0]);
  const color = quakeWaveColor(event);
  const rings = [];
  for (let i = 0; i < QUAKE_WAVE_RINGS; i += 1) {
    const ring = L.circleMarker([pos.lat, pos.lng], {
      renderer: quakeWaveRenderer, pane: "quakeWavePane", interactive: false,
      radius: 0, color, weight: 2, opacity: 0, fill: false
    });
    quakeWaveLayer.addLayer(ring);
    rings.push(ring);
  }
  // 中心の点（輪の出どころが分かるように）
  const core = L.circleMarker([pos.lat, pos.lng], {
    renderer: quakeWaveRenderer, pane: "quakeWavePane", interactive: false,
    radius: 3, color: "#fff", weight: 1, fillColor: color, fillOpacity: 0.95, opacity: 0.95
  });
  quakeWaveLayer.addLayer(core);
  // 実測（震度1以上の最も遠い観測点）があればそれ、無ければ M と深さからの推定
  const feltKm = Number.isFinite(event.feltKm) ? event.feltKm : quakeFeltRadiusKm(event.mag, pos.depthKm);
  const wave = {
    rings, core, color, lat: pos.lat, event,
    start: performance.now(),
    duration: options?.duration || 2600,
    maxR: quakeMagRadius(event.mag),          // M が無いときの画面上の幅（px）
    maxMeters: feltKm ? feltKm * 1000 : null, // 震度1のおよその範囲（m）。輪はここまで広がる
    loop: Boolean(options?.loop)
  };
  quakeWaves.push(wave);
  if (!quakeWaveRaf) quakeWaveRaf = requestAnimationFrame(quakeWaveFrame);
  return wave;
}

function removeQuakeWave(wave) {
  if (!wave) return;
  const index = quakeWaves.indexOf(wave);
  if (index >= 0) quakeWaves.splice(index, 1);
  wave.rings.forEach(ring => quakeWaveLayer.removeLayer(ring));
  quakeWaveLayer.removeLayer(wave.core);
  if (wave.felt) quakeWaveLayer.removeLayer(wave.felt);
}

function clearQuakeWaves(keepLive) {
  quakeWaves.slice().forEach(wave => { if (!(keepLive && wave === quakeLiveWave)) removeQuakeWave(wave); });
  if (!keepLive) hideQuakeInzaiBadge();
}

// 輪ごとに 1/3 ずつ位相をずらし、中心から maxR まで広がりながら薄くなる。
// loop の波紋（最新の地震）は繰り返し、再生の波紋は最後の輪が消えたら片付ける
function quakeWaveFrame(now) {
  quakeWaveRaf = null;
  if (document.hidden) { quakeWaveRaf = requestAnimationFrame(quakeWaveFrame); return; }
  for (const wave of quakeWaves.slice()) {
    const p = (now - wave.start) / wave.duration;
    if (!wave.loop && p >= 1 + (QUAKE_WAVE_RINGS - 1) / QUAKE_WAVE_RINGS) { removeQuakeWave(wave); continue; }
    wave.rings.forEach((ring, i) => {
      let ph = p - i / QUAKE_WAVE_RINGS;
      if (wave.loop) ph = ((ph % 1) + 1) % 1;
      if (ph < 0 || ph > 1) { ring.setStyle({ opacity: 0 }); return; }
      // 震度1の範囲（m）を今のズームの px に直す。全国表示で小さくなりすぎないよう最低 14px
      const maxPx = wave.maxMeters ? Math.max(14, wave.maxMeters / quakeMetersPerPixel(wave.lat)) : wave.maxR;
      ring.setRadius(3 + ph * maxPx);
      ring.setStyle({ opacity: (1 - ph) * 0.85, weight: 2.5 - ph * 1.5 });
    });
  }
  if (quakeWaves.length) quakeWaveRaf = requestAnimationFrame(quakeWaveFrame);
}

// 最新の地震の震源で波紋を繰り返す（層が ON で、再生していないとき）
// ---- 🌍 地震ボタン：まず印西市全域。印西市が揺れた地震なら周辺100kmの震度MAP（2026-10-03 事業主指示）----
const QUAKE_SHINDO_RADIUS_KM = 100;
const quakeShindoLayer = L.layerGroup();
let quakeFocusPending = false;
let quakeShindoFor = null; // 震度MAPを描いた地震（json の名前）

function rememberQuakeView() {
  if (!quakePrevView) quakePrevView = { center: map.getCenter(), zoom: map.getZoom() };
}

function fitInzaiForQuakes() {
  rememberQuakeView();
  map.fitBounds(INZAI_BOUNDS);
}

function quakeShindoBounds() {
  return L.latLng(INZAI_CENTER.lat, INZAI_CENTER.lng).toBounds(QUAKE_SHINDO_RADIUS_KM * 2000);
}

function clearQuakeShindo() {
  quakeShindoLayer.clearLayers();
  quakeShindoFor = null;
}

// 気象庁の詳細JSONの観測点ごとの震度（座標つき）。同じ地震は1回だけ取りに行く
const quakeStationCache = new Map();
function fetchQuakeStationIntensities(event) {
  if (!event?.json) return Promise.resolve([]);
  if (!quakeStationCache.has(event.json)) {
    const base = String(APP_CONFIG.earthquakeDetailBase || "https://www.jma.go.jp/bosai/quake/data/");
    const p = fetch(`${base}${event.json}`, { cache: "force-cache" })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(det => {
        const out = [];
        (det?.Body?.Intensity?.Observation?.Pref || []).forEach(pref => (pref.Area || []).forEach(area => (area.City || []).forEach(city => (city.IntensityStation || []).forEach(st => {
          const text = String(st.Int || "").trim();
          if (intensityRank(text) >= 1 && st.latlon) out.push({ lat: Number(st.latlon.lat), lng: Number(st.latlon.lon), int: text, name: String(st.Name || "") });
        }))));
        return out;
      })
      .catch(error => { console.warn("気象庁 詳細JSON を読めません", event.json, error); quakeStationCache.delete(event.json); return []; });
    quakeStationCache.set(event.json, p);
  }
  return quakeStationCache.get(event.json);
}

// 周辺100kmの震度MAP：観測点を震度の色の四角（震度の数字入り）で置き、100kmの円を破線で示す
async function showQuakeShindoMap(event) {
  if (quakeShindoFor === event.json) return;
  quakeShindoFor = event.json;
  const stations = await fetchQuakeStationIntensities(event);
  if (quakeShindoFor !== event.json || !map.hasLayer(quakeWaveLayer)) return;
  quakeShindoLayer.clearLayers();
  quakeShindoLayer.addLayer(L.circle([INZAI_CENTER.lat, INZAI_CENTER.lng], {
    renderer: quakeWaveRenderer, pane: "quakeWavePane", interactive: false, radius: QUAKE_SHINDO_RADIUS_KM * 1000,
    color: "#16324f", weight: 1.5, dashArray: "6 6", fill: false, opacity: 0.7
  }));
  const near = stations.filter(st => quakeDistanceKm(INZAI_CENTER, st) <= QUAKE_SHINDO_RADIUS_KM)
    .sort((a, b) => intensityRank(a.int) - intensityRank(b.int)); // 強い震度を上に重ねる
  near.forEach(st => {
    const color = QUAKE_INTENSITY_COLORS[st.int] || "#9aa5b1";
    const dark = intensityRank(st.int) >= 6;
    const html = `<span class="quake-shindo-pin" style="background:${color};color:${dark ? "#fff" : "#16324f"}" title="${escapeHtml(st.name)}">${escapeHtml(intensityLabel(st.int))}</span>`;
    quakeShindoLayer.addLayer(L.marker([st.lat, st.lng], {
      pane: "quakeWavePane", interactive: false, keyboard: false,
      icon: L.divIcon({ className: "quake-shindo-icon", html, iconSize: [22, 18], iconAnchor: [11, 9] })
    }));
  });
  quakeShindoLayer.__count = near.length;
  syncQuakeLatestCard();
}

// 🌍 地震ボタンを押したとき：まず印西市全域。最新の地震が印西市で揺れていれば周辺100kmの震度MAP、
// そうでなければ詳細の札（押すと全国を拡大）
function focusQuakeOnPress() {
  fitInzaiForQuakes();
  quakeFocusPending = true;
  runQuakeFocus();
}

function runQuakeFocus() {
  const latest = quakeEvents[0];
  if (!quakeFocusPending || !latest || quakePlayback.active) return;
  quakeFocusPending = false;
  if (latest.inzaiIntensity) {
    rememberQuakeView();
    map.fitBounds(quakeShindoBounds(), { paddingTopLeft: [10, 10], paddingBottomRight: [10, 10] });
    showQuakeShindoMap(latest);
  }
}

// 地震の詳細（枠の中・層が ON の間だけ出る。再生・期間のモードでは隠れる）。最新の地震、または「◀ 前」で遡って見ている地震
function syncQuakeLatestCard() {
  const card = document.getElementById("quake-latest-card");
  if (!card) return;
  const latest = quakeEvents[0];
  if (!latest || !map.hasLayer(quakeWaveLayer)) {
    card.innerHTML = latest ? "" : `<div class="quake-latest-hint">地震情報を読み込み中です</div>`;
    return;
  }
  const rank = intensityRank(latest.maxi);
  const depth = latest.position?.depthKm;
  const step = quakeStepState();
  const title = step.browsing ? `過去の地震（${step.idx + 1}/${step.total}件目）` : latest.provisional ? "最新の地震（速報・仮表示）" : "最新の地震";
  const inzaiChip = latest.inzaiPending ? "印西市 確認中" : latest.inzaiIntensity ? `印西市 震度${escapeHtml(intensityLabel(latest.inzaiIntensity))}` : "印西市 震度の記録なし";
  card.innerHTML = `
    <div class="quake-detail-title">${title}</div>
    <div class="quake-latest-place">${escapeHtml(latest.name || "震源地不明")}</div>
    <div class="quake-detail-sub">${escapeHtml(formatJmaDateTime(latest.at))} 発生${depth !== null && depth !== undefined ? `・深さ約${escapeHtml(String(depth))}km` : ""}</div>
    <div class="quake-detail-chips">
      <span class="chip">${latest.mag ? `M${escapeHtml(String(latest.mag))}` : "M不明"}</span>
      <span class="chip ${rank >= 4 ? "is-red" : ""}">最大震度 ${escapeHtml(latest.maxi ? intensityLabel(latest.maxi) : "なし")}</span>
      <span class="chip ${latest.inzaiIntensity && intensityRank(latest.inzaiIntensity) >= 4 ? "is-red" : ""}">${inzaiChip}</span>
    </div>
    <div class="quake-latest-felt">${escapeHtml(quakeFeltText(latest))}</div>
    ${latest.inzaiPending
      ? `<div class="quake-latest-hint">仮表示です。気象庁の詳細（震源・震度情報）が出ると、印西市の震度と正式な値に置き換わります。</div>`
      : latest.inzaiIntensity
        ? `<div class="quake-latest-hint">印西市の周辺${QUAKE_SHINDO_RADIUS_KM}kmの震度マップを地図に表示中${Number.isFinite(quakeShindoLayer.__count) ? `（${quakeShindoLayer.__count}地点）` : ""}。札を押すと${QUAKE_SHINDO_RADIUS_KM}km圏へ戻ります。</div>`
        : `<div class="quake-latest-hint">印西市では震度の記録がない地震です。札を押すと全国を拡大します。</div>`}
    <div class="quake-latest-step">
      <button type="button" id="quake-latest-prev" ${step.canPrev ? "" : "disabled"} title="1つ前（古い）の地震へ">◀ 前の地震</button>
      <button type="button" id="quake-latest-next" ${step.canNext ? "" : "disabled"} title="1つ後（新しい）の地震へ">次の地震 ▶</button>
    </div>
    ${step.browsing ? `<button type="button" id="quake-latest-reset" class="quake-latest-reset">■ 最新の地震へ戻る</button>` : ""}
    <a href="https://www.jma.go.jp/bosai/map.html#contents=earthquake_map" target="_blank" rel="noreferrer">出典: 気象庁 ${latest.provisional ? "震度速報・震源に関する情報（P2P経由・仮表示）" : "震源・震度情報"}</a>`;
  card.querySelector("#quake-latest-prev")?.addEventListener("click", event => { event.stopPropagation(); stepQuake(1); });
  card.querySelector("#quake-latest-next")?.addEventListener("click", event => { event.stopPropagation(); stepQuake(-1); });
  card.querySelector("#quake-latest-reset")?.addEventListener("click", event => { event.stopPropagation(); resetQuakeBrowse(); });
  // 札を押す：印西市が揺れた地震は100km圏へ、それ以外は全国を拡大（出典リンク・✕・再生ボタンは別の動き）
  card.onclick = event => {
    if (event.target.closest("a, button")) return;
    if (latest.inzaiIntensity) map.fitBounds(quakeShindoBounds(), { paddingTopLeft: [10, 10], paddingBottomRight: [10, 10] });
    else fitJapanForQuakes({ remember: true });
  };
}

function updateQuakeLiveWave() {
  syncQuakeLatestCard();
  runQuakeFocus();
  if (quakeLiveWave) { removeQuakeWave(quakeLiveWave); quakeLiveWave = null; }
  renderQuakePlayIdle(); // 枠の「最新」の行は層が OFF でも最新にしておく（再生中は何もしない）
  if (!map.hasLayer(quakeWaveLayer) || quakePlayback.active) return;
  const latest = quakeEvents[0];
  if (!latest) return;
  quakeLiveWave = addQuakeWave(latest, { loop: true, duration: 2600 });
  drawQuakeLiveFelt(latest);
  showQuakeInzaiBadge(latest);
  // 気象庁の詳細JSONが読めたら、推定の円を実測（観測点の外周）に置き換える
  fetchQuakeFelt(latest).then(felt => {
    if (!felt || !quakeLiveWave || quakeLiveWave.event !== latest) return;
    drawQuakeLiveFelt(latest);
    renderQuakePlayIdle();
    syncQuakeLatestCard();
  });
}

// 最新の地震の「震度1の範囲」：実測があれば観測点の外周（実線）、無ければ推定の円（破線）
function drawQuakeLiveFelt(event) {
  if (!quakeLiveWave) return;
  if (quakeLiveWave.felt) { quakeWaveLayer.removeLayer(quakeLiveWave.felt); quakeLiveWave.felt = null; }
  const style = { renderer: quakeWaveRenderer, pane: "quakeWavePane", interactive: false, color: quakeLiveWave.color, weight: 1.2, opacity: 0.7 };
  if (Number.isFinite(event.feltKm) && Array.isArray(event.feltHull) && event.feltHull.length >= 3) {
    quakeLiveWave.felt = L.polygon(event.feltHull, { ...style, fillColor: quakeLiveWave.color, fillOpacity: 0.06 });
  } else {
    const km = Number.isFinite(event.feltKm) ? event.feltKm : quakeFeltRadiusKm(event.mag, event.position.depthKm);
    if (!km) return;
    quakeLiveWave.felt = L.circle([event.position.lat, event.position.lng], { ...style, radius: km * 1000, dashArray: "4 6", opacity: 0.6, fill: false });
  }
  quakeWaveLayer.addLayer(quakeLiveWave.felt);
}

// 日本全体を、右上の枠（関東の上に重なる）を避けて左寄せで収める
function fitJapanForQuakes(options) {
  // remember: 閉じたときに戻す位置を覚える（🌍 地震ボタンから来たとき）。枠の「🗾 全国」は覚えない
  if (options?.remember && !quakePrevView) quakePrevView = { center: map.getCenter(), zoom: map.getZoom() };
  const panel = document.getElementById("quake-play-panel");
  const panelW = panel && !panel.hidden ? panel.offsetWidth : 0;
  // 枠を避けた残りに日本（ズーム4で約300px）が入るときだけ右に余白を取る。
  // 入らない幅（スマホ）は枠が地図の上側を覆うので、その分だけ上に余白を取って日本を枠の下に出す
  const roomRight = map.getSize().x - panelW - 26 >= 280;
  let top = 10;
  if (!roomRight && panel && !panel.hidden) {
    const mapTop = map.getContainer().getBoundingClientRect().top;
    top = Math.max(10, Math.round(panel.getBoundingClientRect().bottom - mapTop + 8));
  }
  map.fitBounds(JAPAN_BOUNDS, { paddingTopLeft: [10, top], paddingBottomRight: [roomRight ? panelW + 16 : 10, 10] });
}

// 枠のモード（2026-10-29 に札と再生の枠を1つに統合）：ふだん＝地震の詳細と「◀ 前／次 ▶」、再生・期間＝期間の指定と再生
function setQuakePlayMode(on) {
  const panel = document.getElementById("quake-play-panel");
  if (!panel) return;
  if (on) panel.hidden = false;
  panel.classList.toggle("is-playmode", on);
  const btn = quakePlayEl("quake-play-mode");
  if (btn) { btn.textContent = on ? "◀ 詳細へ" : "▶ 再生・期間"; btn.setAttribute("aria-pressed", String(on)); }
  if (on) {
    // 期間を選びにきたので、入力欄は開いておく（再生を始めると畳む）
    panel.classList.add("is-expanded");
    const ex = quakePlayEl("quake-play-expand");
    if (ex) { ex.setAttribute("aria-expanded", "true"); ex.textContent = "期間 ▴"; }
  } else {
    collapseQuakePeriod();
  }
}

// 詳細へ戻る：再生はやめて、最新（または遡って見ていた）地震の位置へ地図を戻す
function leaveQuakePlayMode() {
  if (quakePlayback.active) stopQuakePlayback();
  setQuakePlayMode(false);
  quakeFocusPending = true;
  runQuakeFocus();
  focusQuakeEvent();
  quakeFocusPending = false;
  syncQuakeLatestCard();
  renderQuakePlayIdle();
}

// 再生・期間のモードで枠を開く（層が OFF なら ON にし、日本全体へ寄せる）
function openQuakePlayPanel() {
  const box = document.querySelector('[data-overlay="quakes"]');
  if (box && !box.checked) box.click();
  setQuakePlayMode(true);
  syncQuakeLatestCard();
  // 日本全体へ寄せるのは再生を始めたとき（startQuakePlayback）。期間欄が開いた枠のままだと、残りの地図が狭くて世界の縮尺になる
}

function setQuakeLayer(checked) {
  const panel = document.getElementById("quake-play-panel");
  if (checked) {
    quakeLayer.addTo(map);
    quakeWaveLayer.addTo(map);
    quakePlayLayer.addTo(map);
    quakeShindoLayer.addTo(map);
    // 層を ON にすると枠が出る（ふだんは地震の詳細。過去の再生は枠の「▶ 再生・期間」から）
    // 地図は動かさない（印西周辺を見たまま震源を出せるように）。日本全体へは 🌍 地震ボタンか枠の「🗾 全国」で
    if (panel) panel.hidden = false;
    updateQuakeLiveWave();
    if (!quakeEvents.length) renderQuakePlayIdle();
  } else {
    stopQuakePlayback();
    clearQuakeWaves(false);
    quakeLiveWave = null;
    map.removeLayer(quakeLayer);
    map.removeLayer(quakeWaveLayer);
    map.removeLayer(quakePlayLayer);
    map.removeLayer(quakeShindoLayer);
    clearQuakeShindo();
    quakeFocusPending = false;
    setQuakePlayMode(false);
    if (panel) panel.hidden = true;
    syncQuakeLatestCard();
    // 🌍 地震ボタンで日本全体へ移動していたときだけ、押す前の位置へ戻す
    if (quakePrevView) { map.setView(quakePrevView.center, quakePrevView.zoom); quakePrevView = null; }
  }
}

// ---- 期間のデータ ------------------------------------------------
// P2P地震情報の /v2/jma/quake は1ページ（100件）に 6〜12秒かかり、同時に投げても直列に処理される
// （2026-10-02 実測。/v2/history は速いが直近3週間しか持たない）。1年分＝約25ページ＝4分前後。
// そこで ①月ごとに古い方から読み、最初の月が届いた時点で再生を始める（追いついたら読み込みを待つ）、
// ②終わった月は端末（localStorage）に30日おぼえて2回目は待たない、③直近1か月は気象庁の一覧で済ませる。
const P2P_SCALE_LABEL = { 10: "1", 20: "2", 30: "3", 40: "4", 45: "5-", 50: "5+", 55: "6-", 60: "6+", 70: "7" };
const QUAKE_MONTH_CACHE_KEY = "cbiQuakeMonths.v2"; // v2: 実測の範囲（f, c）を追加
const QUAKE_MONTH_CACHE_DAYS = 30;

function quakeJstParts(ms) {
  const parts = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = type => parts.find(p => p.type === type)?.value || "";
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")) };
}

function quakeDateKeyJst(ms) {
  const { y, m, d } = quakeJstParts(ms);
  return `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}`;
}

function jstMonthStart(y, m) { // m は 1〜12。13 は翌年1月
  const yy = y + Math.floor((m - 1) / 12);
  const mm = ((m - 1) % 12) + 1;
  return new Date(`${yy}-${String(mm).padStart(2, "0")}-01T00:00:00+09:00`).getTime();
}

// 期間を日本時間の月で区切る（古い順）。各区切りは期間の端で切り詰める
function quakeMonthChunks(fromMs, toMs) {
  const chunks = [];
  let { y, m } = quakeJstParts(fromMs);
  for (let guard = 0; guard < 60; guard += 1) {
    const start = jstMonthStart(y, m);
    const end = jstMonthStart(y, m + 1) - 1;
    if (start > toMs) break;
    chunks.push({ key: `${y}-${String(m).padStart(2, "0")}`, monthStart: start, monthEnd: end, from: Math.max(start, fromMs), to: Math.min(end, toMs) });
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return chunks;
}

function parseP2pTime(text) {
  const m = String(text || "").match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return NaN;
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`).getTime();
}

function p2pToEvent(item) {
  const eq = item?.earthquake;
  const hypo = eq?.hypocenter;
  if (!eq || !hypo) return null;
  const lat = Number(hypo.latitude);
  const lng = Number(hypo.longitude);
  // 震源が未定（-200）や震度速報だけのものは出さない
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat <= -90 || lng <= -180) return null;
  const atMs = parseP2pTime(eq.time);
  if (!Number.isFinite(atMs)) return null;
  const mag = Number(hypo.magnitude);
  const depth = Number(hypo.depth);
  const inzai = (item.points || []).find(point => String(point.addr || "").includes("印西市"));
  return {
    at: new Date(atMs).toISOString(),
    atMs,
    name: hypo.name || "",
    mag: Number.isFinite(mag) && mag >= 0 ? String(mag) : "",
    maxi: P2P_SCALE_LABEL[Number(eq.maxScale)] || "",
    position: { lat, lng, depthKm: Number.isFinite(depth) && depth >= 0 ? depth : null },
    inzaiIntensity: inzai ? (P2P_SCALE_LABEL[Number(inzai.scale)] || "") : "",
    source: "p2p",
    // 震度1以上を観測した観測点名（座標表で引いて実測の範囲にする。終わったら消す）
    pointNames: (item.points || []).filter(p => !p.isArea && Number(p.scale) >= 10 && p.addr).map(p => String(p.addr))
  };
}

// 端末に残す形（短く）。t 発生時刻ms／n 震源名／m M／i 最大震度／la lo 緯度経度／d 深さkm／z 印西市の震度
// f 震度1以上の最も遠い観測点までの距離km（実測）／c その観測点数
function quakeEventToCompact(e) { return { t: e.atMs, n: e.name, m: e.mag, i: e.maxi, la: e.position.lat, lo: e.position.lng, d: e.position.depthKm, z: e.inzaiIntensity, f: Number.isFinite(e.feltKm) ? Math.round(e.feltKm) : undefined, c: e.feltCount || undefined }; }
function quakeEventFromCompact(c) {
  const e = { at: new Date(c.t).toISOString(), atMs: c.t, name: c.n || "", mag: c.m || "", maxi: c.i || "", position: { lat: c.la, lng: c.lo, depthKm: c.d ?? null }, inzaiIntensity: c.z || "", source: "p2p" };
  if (Number.isFinite(c.f)) { e.feltKm = c.f; e.feltCount = c.c || 0; }
  return e;
}

function readQuakeMonthCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(QUAKE_MONTH_CACHE_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}

function getCachedQuakeMonth(key) {
  const entry = readQuakeMonthCache()[key];
  if (!entry || !Array.isArray(entry.events)) return null;
  if (Date.now() - Number(entry.saved || 0) > QUAKE_MONTH_CACHE_DAYS * 24 * 3600 * 1000) return null;
  return entry.events.map(quakeEventFromCompact);
}

function putCachedQuakeMonth(key, events) {
  try {
    const store = readQuakeMonthCache();
    store[key] = { saved: Date.now(), events: events.map(quakeEventToCompact) };
    // 古いものから落として、だいたい24か月分までにする
    const keys = Object.keys(store).sort();
    while (keys.length > 24) delete store[keys.shift()];
    localStorage.setItem(QUAKE_MONTH_CACHE_KEY, JSON.stringify(store));
  } catch (error) { console.warn("地震の月キャッシュを保存できません", error); }
}

async function fetchP2pQuakes(fromMs, toMs, token, onProgress) {
  const endpoint = String(APP_CONFIG.p2pQuakeEndpoint || "https://api.p2pquake.net/v2/jma/quake");
  const seen = new Set();
  const events = [];
  const pageSize = 100;
  const maxPages = 12; // 1か月に100件超のページが12も続くことはない（通常は1〜3ページ）
  for (let page = 0; page < maxPages; page += 1) {
    const url = `${endpoint}?limit=${pageSize}&offset=${page * pageSize}&since_date=${quakeDateKeyJst(fromMs)}&until_date=${quakeDateKeyJst(toMs)}`;
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const items = await response.json();
    if (quakePlayback.token !== token) throw new Error("中止");
    if (!Array.isArray(items) || !items.length) break;
    let oldest = Infinity;
    items.forEach(item => {
      const event = p2pToEvent(item);
      if (!event) return;
      oldest = Math.min(oldest, event.atMs);
      // 同じ地震に速報・詳細と複数の発表があるので、発生時刻＋震源名で1件にする（新しい発表が先に来る）
      const key = `${event.atMs}|${event.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (event.atMs >= fromMs && event.atMs <= toMs) events.push(event);
    });
    onProgress?.(events.length);
    if (items.length < pageSize || oldest < fromMs) break;
  }
  // 観測点名を座標表で引いて、震度1以上の最も遠い観測点までの距離を付ける
  const table = await ensureQuakeStations();
  events.forEach(e => { quakeFeltFromNames(e, e.pointNames, table); delete e.pointNames; });
  return events;
}

function jmaArchiveEvents(fromMs, toMs) {
  return quakeJmaArchive
    .map(event => ({ ...event, atMs: new Date(event.at).getTime(), source: "jma" }))
    .filter(event => Number.isFinite(event.atMs) && event.atMs >= fromMs && event.atMs <= toMs);
}

function quakeJmaOldest() {
  return quakeJmaArchive.reduce((min, event) => Math.min(min, new Date(event.at).getTime() || Infinity), Infinity);
}

// 月ごとに古い方から読み、1区切りごとに onChunk(events, info) を呼ぶ。
// info: { done, total, source, partial }。P2P が落ちていたら、その月は飛ばして気象庁で読める月だけ続ける
async function loadQuakeRangeProgressive(fromMs, toMs, token, onChunk) {
  const jmaOldest = quakeJmaOldest();
  const chunks = quakeMonthChunks(fromMs, toMs);
  const sources = new Set();
  let partial = false;
  let p2pDown = false;
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    let events = null;
    let source = "";
    if (quakeJmaArchive.length && jmaOldest <= chunk.from) {
      events = jmaArchiveEvents(chunk.from, chunk.to);
      source = "気象庁 震源・震度情報";
    } else {
      const cached = getCachedQuakeMonth(chunk.key);
      if (cached) {
        events = cached.filter(e => e.atMs >= chunk.from && e.atMs <= chunk.to);
        source = "P2P地震情報（気象庁の発表の転載・端末に保存した分）";
      } else if (!p2pDown) {
        try {
          const monthComplete = chunk.monthEnd < Date.now() - 24 * 3600 * 1000;
          // 終わった月は月全体を読んで保存し、次からは待たずに済むようにする
          const got = await fetchP2pQuakes(monthComplete ? chunk.monthStart : chunk.from, monthComplete ? chunk.monthEnd : chunk.to, token,
            n => setQuakePlayStatus(`読み込み中… ${chunk.key.replace("-", "/")}月 ${n}件（${i + 1}/${chunks.length}か月）`));
          if (monthComplete) putCachedQuakeMonth(chunk.key, got);
          events = got.filter(e => e.atMs >= chunk.from && e.atMs <= chunk.to);
          source = "P2P地震情報（気象庁の発表の転載）";
        } catch (error) {
          if (error?.message === "中止") throw error;
          console.warn("P2P地震情報 取得失敗", chunk.key, error);
          p2pDown = true;
        }
      }
      if (!events) {
        // P2P が使えない月：気象庁の一覧にかかる分だけ（無ければ0件）
        events = jmaArchiveEvents(chunk.from, chunk.to);
        source = events.length ? "気象庁（P2P地震情報に接続できないため一部）" : "";
        partial = true;
      }
    }
    if (quakePlayback.token !== token) throw new Error("中止");
    if (source) sources.add(source);
    onChunk(events, { done: i + 1, total: chunks.length, chunkEnd: chunk.to, source: [...sources].join("／"), partial });
  }
}

// ---- 再生 ------------------------------------------------------------
function quakePlayEl(id) { return document.getElementById(id); }

function setQuakePlayStatus(text, isError) {
  const node = quakePlayEl("quake-play-status");
  if (!node) return;
  node.textContent = text || "";
  node.classList.toggle("is-error", Boolean(isError));
}

function formatQuakeClock(ms) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"
  }).format(new Date(ms));
}

// 震度1の範囲の説明。実測（観測点）か推定（式）かを必ず書く
function quakeFeltText(event) {
  if (Number.isFinite(event.feltKm)) return `震度1以上の観測 最遠 約${Math.round(event.feltKm)}km（${event.feltCount || "?"}地点）`;
  const est = quakeFeltRadiusKm(event.mag, event.position?.depthKm);
  return est ? `震度1のおよその範囲 約${Math.round(est)}km（推定・観測点の記録待ち）` : "震度1の範囲 不明";
}

function quakeEventLine(event) {
  const parts = [formatQuakeClock(event.atMs ?? new Date(event.at).getTime()), event.name || "震源地不明"];
  if (event.mag) parts.push(`M${event.mag}`);
  parts.push(event.maxi ? `最大震度${intensityLabel(event.maxi)}` : "震度なし");
  if (event.inzaiIntensity) parts.push(`印西市 震度${intensityLabel(event.inzaiIntensity)}`);
  return parts.join(" ");
}

// ---- 過去の地震を1件ずつ遡る（2026-10-29 事業主指示「過去の地震をボタンで一つづつ遡りたい」） ----
// 「◀ 前」で1つ古い地震、「次 ▶」で1つ新しい地震へ。見ている地震は最新の地震と同じ作り（震源の丸・波紋・印西市の札）で出す。
// 対象は気象庁の一覧（約1か月・200件ほど）。それより前は「期間」で指定して再生する。「震度〇以上」「印西市だけ」のしぼり込みも守る
let quakeBrowseKey = null; // null＝最新。値＝いま見ている地震の「発生時刻|震源名」
const quakeKey = e => `${e.at}|${e.name}`;

function quakeBrowseList() {
  const minRank = Number(quakePlayEl("quake-play-minint")?.value || 0);
  const inzaiOnly = !!quakePlayEl("quake-play-inzai")?.checked;
  return quakeJmaArchive.filter(e => (minRank <= 0 || intensityRank(e.maxi) >= minRank) && (!inzaiOnly || e.inzaiIntensity));
}

// 一覧を取り直したあと（10分おき・P2P通知）も、見ている地震を動かさない。しぼり込みで消えたら最新へ戻す
function applyQuakeBrowse() {
  if (!quakeBrowseKey) return;
  const list = quakeBrowseList();
  const i = list.findIndex(e => quakeKey(e) === quakeBrowseKey);
  if (i < 0) { quakeBrowseKey = null; return; }
  quakeEvents = list.slice(i, i + 20);
}

// いま出している地震（quakeEvents[0]）へ地図を寄せる。印西市で揺れた地震は100km圏、それ以外はその震源へ
function focusQuakeEvent() {
  const ev = quakeEvents[0];
  if (ev && !ev.inzaiIntensity && ev.position) map.flyTo([ev.position.lat, ev.position.lng], 6, { duration: 0.6 });
}

function resetQuakeBrowse() {
  quakeBrowseKey = null;
  quakeEvents = quakeJmaArchive.slice(0, 20);
  mergeQuakeProvisional();
  quakeFocusPending = true;
  renderQuakeLayer();
  focusQuakeEvent();
  quakeFocusPending = false;
  renderQuakePlayIdle();
}

// dir = +1：1つ古い地震へ／-1：1つ新しい地震へ。再生中は再生中の地震の列を1件ずつ動く
function stepQuake(dir) {
  if (quakePlayback.active) { stepQuakePlayback(dir); return; }
  const list = quakeBrowseList();
  if (!list.length) return;
  // 最新の地震がしぼり込みに合わないときは cur=-1（「前」で、合う中で最も新しい地震へ）
  const cur = quakeBrowseKey ? Math.max(0, list.findIndex(e => quakeKey(e) === quakeBrowseKey)) : (list[0] === quakeJmaArchive[0] ? 0 : -1);
  const i = Math.min(list.length - 1, Math.max(0, cur + dir));
  if (i === cur && quakeBrowseKey) { renderQuakePlayIdle(); return; }
  // 先頭が本当の最新（仮表示は除く）なら「最新」に戻す
  quakeBrowseKey = i === 0 && list[0] === quakeJmaArchive[0] ? null : quakeKey(list[i]);
  if (quakeBrowseKey) quakeEvents = list.slice(i, i + 20);
  else { quakeEvents = quakeJmaArchive.slice(0, 20); mergeQuakeProvisional(); }
  quakeFocusPending = true;
  renderQuakeLayer(); // 震源の丸・波紋・印西市の札を、この地震で描き直す。印西市で揺れた地震は100km圏へ寄る
  focusQuakeEvent();
  quakeFocusPending = false;
  renderQuakePlayIdle();
}

// 再生中：いま出している最後の地震の1つ前／1つ先へ時刻を動かす（再生は止める）
function stepQuakePlayback(dir) {
  const p = quakePlayback;
  if (!p.events.length) return;
  setQuakePlaying(false);
  const last = p.cursor - 1; // いま出している最後の地震の番号（まだ何も出ていなければ -1）
  const target = p.events[Math.max(0, Math.min(p.events.length - 1, last - dir))];
  if (dir > 0 && last <= 0) seekQuakePlayback(p.from); // いちばん古い地震より前＝始まりに戻る
  else if (target) seekQuakePlayback(target.atMs);
}

// 「◀ 前」「次 ▶」を押せるか。再生中は再生の列の中、そうでなければ気象庁の一覧の中
function quakeStepState() {
  if (quakePlayback.active) {
    return { canPrev: quakePlayback.events.length > 0 && quakePlayback.cursor > 0, canNext: quakePlayback.cursor < quakePlayback.events.length, browsing: false, idx: 0, total: 0 };
  }
  const list = quakeBrowseList();
  const cur = quakeBrowseKey ? list.findIndex(e => quakeKey(e) === quakeBrowseKey) : (list[0] === quakeJmaArchive[0] ? 0 : -1);
  return { canPrev: list.length > 0 && cur < list.length - 1, canNext: !!quakeBrowseKey && cur > 0, browsing: !!quakeBrowseKey && cur >= 0, idx: Math.max(0, cur), total: list.length };
}

function updateQuakeStepButtons() {
  const prev = quakePlayEl("quake-play-prev");
  const next = quakePlayEl("quake-play-next");
  if (!prev || !next) return;
  const st = quakeStepState();
  prev.disabled = !st.canPrev;
  next.disabled = !st.canNext;
}

// 再生していないとき：最新（または遡って見ている）地震を見出しに出し、つまみは右端（＝最新の発生時刻）
function renderQuakePlayIdle() {
  if (quakePlayback.active) { updateQuakeStepButtons(); return; }
  const latest = quakeEvents[0];
  const time = quakePlayEl("quake-play-time");
  const caption = quakePlayEl("quake-play-caption");
  const slider = quakePlayEl("quake-play-slider");
  const button = quakePlayEl("quake-play-toggle");
  const list = quakeBrowseList();
  const cur = quakeBrowseKey ? list.findIndex(e => quakeKey(e) === quakeBrowseKey) : 0;
  const browsing = !!quakeBrowseKey && cur >= 0;
  if (time) time.textContent = latest ? formatQuakeClock(new Date(latest.at).getTime()) : "--";
  if (caption) caption.textContent = latest ? `${browsing ? `過去(${cur + 1}/${list.length})` : "最新"}: ${quakeEventLine({ ...latest, atMs: new Date(latest.at).getTime() })}／${quakeFeltText(latest)}` : "地震情報を読み込み中です";
  if (slider) { slider.value = "1000"; slider.disabled = true; }
  if (button) { button.textContent = "▶ 再生"; button.disabled = true; }
  const atOldest = list.length > 0 && cur >= list.length - 1;
  setQuakePlayStatus(!latest ? "" : atOldest ? "ここが気象庁の一覧でいちばん古い地震です。これより前は「期間」で指定してください" : browsing ? "「次 ▶」で新しい地震へ、「■ 最新へ」で最新に戻ります" : "「◀ 前」で1つ前の地震へ。期間を選ぶと、その期間の地震を早送りで再生します");
  const panel = quakePlayEl("quake-play-panel");
  panel?.classList.remove("is-playing");
  panel?.classList.toggle("is-browsing", browsing);
  updateQuakeStepButtons();
}

function stopQuakePlayback() {
  quakePlayback.token += 1;
  quakePlayback.playing = false;
  quakePlayback.active = false;
  quakePlayback.loading = false;
  if (quakePlayback.raf) cancelAnimationFrame(quakePlayback.raf);
  quakePlayback.raf = null;
  quakePlayback.events = [];
  quakePlayback.allEvents = [];
  quakePlayback.lastEvent = null;
  quakePlayback.lastDot = null;
  quakePlayLayer.clearLayers();
  clearQuakeWaves(false);
  quakeLiveWave = null;
  if (map.hasLayer(quakeWaveLayer)) {
    if (!map.hasLayer(quakeLayer)) quakeLayer.addTo(map);
    updateQuakeLiveWave();
  }
  document.querySelectorAll("#quake-play-panel [data-qrange]").forEach(btn => btn.setAttribute("aria-pressed", "false"));
  renderQuakePlayIdle();
}

function quakeRangeFromKey(key) {
  const DAY = 24 * 3600 * 1000;
  const to = Date.now();
  if (key === "7d") return { from: to - 7 * DAY, to };
  if (key === "30d") return { from: to - 30 * DAY, to };
  if (key === "90d") return { from: to - 90 * DAY, to };
  if (key === "365d") return { from: to - 365 * DAY, to };
  return null;
}

function pickQuakeSpeed(fromMs, toMs) {
  const days = (toMs - fromMs) / (24 * 3600 * 1000);
  if (days <= 8) return "1h";
  if (days <= 40) return "6h";
  if (days <= 120) return "1d";
  return "1w";
}

// 「震度〇以上」のしぼり込みを allEvents に当てて events を作り直す。再生中なら今の時刻までの点を置き直す
function applyQuakeMinRank(reseek) {
  const sel = quakePlayEl("quake-play-minint");
  quakePlayback.minRank = Number(sel?.value || 0);
  // 印西市のみ：市内の観測点で震度1以上の記録がある地震だけ（2026-10-03 事業主指示）
  quakePlayback.inzaiOnly = !!quakePlayEl("quake-play-inzai")?.checked;
  quakePlayback.events = quakePlayback.allEvents.filter(e =>
    (quakePlayback.minRank <= 0 || intensityRank(e.maxi) >= quakePlayback.minRank) && (!quakePlayback.inzaiOnly || e.inzaiIntensity));
  if (reseek && quakePlayback.active) seekQuakePlayback(quakePlayback.now);
  else quakePlayback.cursor = quakePlayback.events.filter(e => e.atMs <= quakePlayback.now).length;
  updateQuakeStepButtons(); // 読み込みが進んだら「前／次」を押せるようにする
}

function quakeLoadingStatus(info) {
  const rankLabel = { 1: "1", 2: "2", 3: "3", 4: "4", 5: "5弱" }[quakePlayback.minRank] || "";
  const filtered = quakePlayback.minRank > 0 || quakePlayback.inzaiOnly;
  const cond = [quakePlayback.inzaiOnly ? "印西市で震度1以上" : "", quakePlayback.minRank > 0 ? `最大震度${rankLabel}以上` : ""].filter(Boolean).join("・");
  const n = filtered ? `${quakePlayback.events.length}件（${cond}・全${quakePlayback.allEvents.length}件のうち）` : `${quakePlayback.allEvents.length}件`;
  if (quakePlayback.loading) return `${n} 読み込み中 ${info.done}/${info.total}か月（出典: ${info.source || "—"}）`;
  return `${n}（出典: ${info.source || "—"}）${info.partial ? " ※一部の月は読めていません" : ""}`;
}

async function startQuakePlayback(fromMs, toMs) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) { setQuakePlayStatus("期間の始まりと終わりを確かめてください", true); return; }
  if (toMs - fromMs > 400 * 24 * 3600 * 1000) { setQuakePlayStatus("一度に再生できるのは400日までです", true); return; }
  // 層が OFF のまま押されたら ON にする（枠は層と一緒に出る）
  const box = document.querySelector('[data-overlay="quakes"]');
  if (box && !box.checked) box.click();
  stopQuakePlayback();
  quakeBrowseKey = null; // 遡って見ていた地震は、再生を始めたらやめる
  // 再生する地震は全国に散らばるので、印西周辺を見たままだと点が見えない。日本全体へ寄せる
  quakeFocusPending = false;
  clearQuakeShindo();
  openQuakePlayPanel();
  // スマホは期間の入力欄が地図を覆うので、再生を始めたら畳む（2026-10-29 事業主指摘「スマホだと地震は画面が隠れて見えない」）
  collapseQuakePeriod();
  fitJapanForQuakes({ remember: true }); // 枠が畳まれた後の残りの地図に、日本全体を収める
  const token = quakePlayback.token;
  quakePlayback.active = true;
  quakePlayback.loading = true;
  quakePlayback.from = fromMs;
  quakePlayback.to = toMs;
  quakePlayback.now = fromMs;
  quakePlayback.loadedUntil = fromMs;
  quakePlayback.cursor = 0;
  quakePlayback.source = "";
  if (quakeLiveWave) { removeQuakeWave(quakeLiveWave); quakeLiveWave = null; }
  hideQuakeInzaiBadge(); // 最新の地震の札は再生では出し直す
  map.removeLayer(quakeLayer); // 直近20件の丸は再生の点と紛れるので、再生中は消す
  const speedSel = quakePlayEl("quake-play-speed");
  if (speedSel) { speedSel.value = pickQuakeSpeed(fromMs, toMs); quakePlayback.speed = QUAKE_SPEEDS.find(s => s.key === speedSel.value)?.msPerSec || quakePlayback.speed; }
  quakePlayEl("quake-play-panel")?.classList.add("is-playing");
  setQuakePlayStatus("読み込み中…");
  const slider = quakePlayEl("quake-play-slider");
  if (slider) { slider.disabled = true; slider.value = "0"; }
  const button = quakePlayEl("quake-play-toggle");
  if (button) { button.disabled = true; button.textContent = "▶ 再生"; }
  const caption = quakePlayEl("quake-play-caption");
  if (caption) caption.textContent = "読み込み中…";
  renderQuakePlayClock();
  let started = false;
  let lastInfo = { done: 0, total: 0, source: "", partial: false };
  try {
    await loadQuakeRangeProgressive(fromMs, toMs, token, (events, info) => {
      if (quakePlayback.token !== token) return;
      lastInfo = info;
      quakePlayback.allEvents.push(...events);
      quakePlayback.allEvents.sort((a, b) => a.atMs - b.atMs);
      applyQuakeMinRank(false);
      quakePlayback.loadedUntil = info.chunkEnd;
      quakePlayback.source = info.source;
      if (info.done >= info.total) quakePlayback.loading = false;
      setQuakePlayStatus(quakeLoadingStatus(info), info.partial && !quakePlayback.loading);
      if (!started && (quakePlayback.events.length || !quakePlayback.loading)) {
        started = true;
        if (slider) slider.disabled = false;
        if (button) button.disabled = false;
        if (!quakePlayback.events.length && !quakePlayback.loading) { setQuakePlayStatus(`この期間の地震はありません（出典: ${info.source || "—"}）`, true); renderQuakePlayClock(); return; }
        setQuakePlaying(true);
      }
    });
  } catch (error) {
    if (quakePlayback.token !== token) return;
    setQuakePlayStatus(`読み込めませんでした: ${error?.message || "不明なエラー"}`, true);
    quakePlayback.loading = false;
    return;
  }
  if (quakePlayback.token !== token) return;
  quakePlayback.loading = false;
  quakePlayback.loadedUntil = toMs;
  if (quakePlayback.playing || quakePlayback.now < toMs) setQuakePlayStatus(quakeLoadingStatus(lastInfo), lastInfo.partial);
}

function setQuakePlaying(playing) {
  if (!quakePlayback.active) return;
  if (playing && quakePlayback.now >= quakePlayback.to) seekQuakePlayback(quakePlayback.from);
  quakePlayback.playing = playing;
  const button = quakePlayEl("quake-play-toggle");
  if (button) button.textContent = playing ? "⏸ 一時停止" : "▶ 再生";
  if (quakePlayback.raf) cancelAnimationFrame(quakePlayback.raf);
  quakePlayback.raf = null;
  if (playing) {
    quakePlayback.lastTick = performance.now();
    quakePlayback.raf = requestAnimationFrame(quakePlayTick);
  }
}

function quakePlayTick(ts) {
  quakePlayback.raf = null;
  if (!quakePlayback.playing) return;
  const dt = Math.min(ts - quakePlayback.lastTick, 250); // タブを離れていた間は飛ばさない
  quakePlayback.lastTick = ts;
  // 読み込みが終わった時刻（loadedUntil）より先へは進まず、そこで待つ
  const limit = quakePlayback.loading ? Math.min(quakePlayback.to, quakePlayback.loadedUntil) : quakePlayback.to;
  quakePlayback.now = Math.min(limit, Math.max(quakePlayback.now, quakePlayback.now + dt / 1000 * quakePlayback.speed));
  while (quakePlayback.cursor < quakePlayback.events.length && quakePlayback.events[quakePlayback.cursor].atMs <= quakePlayback.now) {
    emitQuakePlayEvent(quakePlayback.events[quakePlayback.cursor], true);
    quakePlayback.cursor += 1;
  }
  // 気象庁の一覧から来た地震は詳細JSONで実測の範囲を取る（届いたら動いている輪に反映）。先の6件も先に読んでおく
  for (let i = Math.max(0, quakePlayback.cursor - 1); i < Math.min(quakePlayback.events.length, quakePlayback.cursor + 6); i += 1) {
    const e = quakePlayback.events[i];
    if (e.json && !Number.isFinite(e.feltKm) && !quakeDetailCache.has(e.json)) fetchQuakeFelt(e);
  }
  renderQuakePlayClock();
  if (!quakePlayback.loading && quakePlayback.now >= quakePlayback.to) { setQuakePlaying(false); setQuakePlayStatus(`再生おわり：${quakePlayback.events.length}件${quakePlayback.minRank > 0 || quakePlayback.inzaiOnly ? `（全${quakePlayback.allEvents.length}件のうち）` : ""}（出典: ${quakePlayback.source}）`); return; }
  quakePlayback.raf = requestAnimationFrame(quakePlayTick);
}

function quakePlayDot(event) {
  const rank = intensityRank(event.maxi);
  const m = Number(event.mag);
  const radius = 2.5 + (Number.isFinite(m) ? Math.max(0, m - 1) * 1.1 : 1) + rank * 0.4;
  const dot = L.circleMarker([event.position.lat, event.position.lng], {
    renderer: quakePlayRenderer, pane: "quakePlayPane",
    radius, color: "#fff", weight: 0.8, fillColor: quakeWaveColor(event), fillOpacity: 0.6, opacity: 0.9
  });
  dot.bindPopup(`
    <div class="popup-title">震源: ${escapeHtml(event.name || "不明")}</div>
    <div class="shelter-popup-badges">
      <span class="badge ${rank >= 4 ? "red" : "blue"}">最大震度 ${escapeHtml(intensityLabel(event.maxi))}</span>
      <span class="badge blue">M${escapeHtml(event.mag || "-")}</span>
    </div>
    <div>${escapeHtml(formatQuakeClock(event.atMs))}</div>
    ${event.position.depthKm !== null ? `<div class="detail-meta">深さ 約${escapeHtml(String(event.position.depthKm))}km</div>` : ""}
    ${event.inzaiIntensity ? `<div class="shelter-evidence"><strong>印西市の震度 ${escapeHtml(intensityLabel(event.inzaiIntensity))}</strong></div>` : ""}
    <div class="detail-meta">${escapeHtml(quakeFeltText(event))}</div>
    <div class="detail-meta">出典: ${escapeHtml(quakePlayback.source)}</div>
  `);
  return dot;
}

function quakeLabelKeep(event) {
  return intensityRank(event.maxi) >= 3 || Number(event.mag) >= 4;
}

function emitQuakePlayEvent(event, withWave) {
  const dot = quakePlayDot(event);
  quakePlayLayer.addLayer(dot);
  // 数値ラベル：震度3以上か M4以上は残す。それ以外は直前の1件だけ出し、次が来たら外す（点が多すぎて読めなくなるため）
  const label = quakeLabelText(event);
  const keep = quakeLabelKeep(event);
  if (quakePlayback.lastDot && !quakePlayback.lastDot._quakeKeep) quakePlayback.lastDot.unbindTooltip();
  if (label) dot.bindTooltip(label, { permanent: true, direction: "top", offset: [0, -dot.getRadius()], className: `quake-label${keep ? "" : " is-passing"}` });
  dot._quakeKeep = keep;
  quakePlayback.lastDot = dot;
  if (withWave) addQuakeWave(event, { loop: false, duration: 1600 });
  quakePlayback.lastEvent = event;
  if (withWave && quakeCoversInzai(event)) showQuakeInzaiBadge(event);
}

// つまみを動かしたとき：その時刻までの地震を点で置き直す（波紋は出さない）
function seekQuakePlayback(ms) {
  const limit = quakePlayback.loading ? Math.min(quakePlayback.to, quakePlayback.loadedUntil) : quakePlayback.to;
  quakePlayback.now = Math.max(quakePlayback.from, Math.min(limit, ms));
  quakePlayLayer.clearLayers();
  clearQuakeWaves(false);
  quakePlayback.lastEvent = null;
  quakePlayback.lastDot = null;
  quakePlayback.cursor = 0;
  while (quakePlayback.cursor < quakePlayback.events.length && quakePlayback.events[quakePlayback.cursor].atMs <= quakePlayback.now) {
    emitQuakePlayEvent(quakePlayback.events[quakePlayback.cursor], false);
    quakePlayback.cursor += 1;
  }
  // 直前の1件だけ波紋を出して、どこまで来たか分かるようにする
  if (quakePlayback.lastEvent) addQuakeWave(quakePlayback.lastEvent, { loop: false, duration: 1600 });
  refreshQuakeInzaiBadgeForPlayback();
  renderQuakePlayClock();
}

// 期間の入力欄（スマホでは折りたたみ式）を畳む
function collapseQuakePeriod() {
  const panel = quakePlayEl("quake-play-panel");
  if (!panel || !panel.classList.contains("is-expanded")) return;
  panel.classList.remove("is-expanded");
  const btn = quakePlayEl("quake-play-expand");
  if (btn) { btn.setAttribute("aria-expanded", "false"); btn.textContent = "期間 ▾"; }
}

function renderQuakePlayClock() {
  updateQuakeStepButtons();
  const span = quakePlayback.to - quakePlayback.from;
  const slider = quakePlayEl("quake-play-slider");
  if (slider && !quakePlayback.scrubbing && span > 0) slider.value = String(Math.round((quakePlayback.now - quakePlayback.from) / span * 1000));
  const time = quakePlayEl("quake-play-time");
  if (time) time.textContent = formatQuakeClock(quakePlayback.now);
  const caption = quakePlayEl("quake-play-caption");
  if (caption) {
    caption.textContent = quakePlayback.lastEvent
      ? `${quakePlayback.cursor}/${quakePlayback.events.length}件 ${quakeEventLine(quakePlayback.lastEvent)}`
      : (quakePlayback.loading && !quakePlayback.events.length ? "読み込み中…" : `0/${quakePlayback.events.length}件`);
  }
}

(function bindQuakePlayPanel() {
  const panel = document.getElementById("quake-play-panel");
  if (!panel) return;
  panel.querySelectorAll("[data-qrange]").forEach(btn => btn.addEventListener("click", () => {
    const range = quakeRangeFromKey(btn.dataset.qrange);
    if (!range) return;
    panel.querySelectorAll("[data-qrange]").forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
    const fromInput = quakePlayEl("quake-play-from");
    const toInput = quakePlayEl("quake-play-to");
    if (fromInput) fromInput.value = quakeDateKeyJst(range.from).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    if (toInput) toInput.value = quakeDateKeyJst(range.to).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    startQuakePlayback(range.from, range.to);
  }));
  quakePlayEl("quake-play-apply")?.addEventListener("click", () => {
    const fromValue = quakePlayEl("quake-play-from")?.value;
    const toValue = quakePlayEl("quake-play-to")?.value;
    if (!fromValue) { setQuakePlayStatus("始まりの日を入れてください（終わりが空なら今日まで）", true); return; }
    const from = new Date(`${fromValue}T00:00:00+09:00`).getTime();
    const to = toValue ? Math.min(Date.now(), new Date(`${toValue}T23:59:59+09:00`).getTime()) : Date.now();
    panel.querySelectorAll("[data-qrange]").forEach(b => b.setAttribute("aria-pressed", "false"));
    startQuakePlayback(from, to);
  });
  quakePlayEl("quake-play-toggle")?.addEventListener("click", () => setQuakePlaying(!quakePlayback.playing));
  const onFilterChange = () => {
    if (!quakePlayback.active) {
      // 遡って見ているとき：しぼり込みを変えたら、見ている地震が残るかを確かめる（残らなければ最新へ戻す）
      if (quakeBrowseKey) { applyQuakeBrowse(); if (quakeBrowseKey) renderQuakeLayer(); else resetQuakeBrowse(); }
      syncQuakeLatestCard(); // 詳細の「前／次」の押せる・押せないを、しぼり込みに合わせて直す
      renderQuakePlayIdle();
    }
    applyQuakeMinRank(true);
    if (quakePlayback.active) setQuakePlayStatus(quakeLoadingStatus({ done: 0, total: 0, source: quakePlayback.source, partial: false }));
  };
  quakePlayEl("quake-play-minint")?.addEventListener("change", onFilterChange);
  quakePlayEl("quake-play-inzai")?.addEventListener("change", onFilterChange);
  quakePlayEl("quake-play-speed")?.addEventListener("change", event => {
    const found = QUAKE_SPEEDS.find(s => s.key === event.target.value);
    if (found) quakePlayback.speed = found.msPerSec;
  });
  const slider = quakePlayEl("quake-play-slider");
  if (slider) {
    const onScrub = () => {
      if (!quakePlayback.active) return;
      const span = quakePlayback.to - quakePlayback.from;
      seekQuakePlayback(quakePlayback.from + Number(slider.value) / 1000 * span);
    };
    slider.addEventListener("pointerdown", () => { quakePlayback.scrubbing = true; });
    slider.addEventListener("input", onScrub);
    slider.addEventListener("change", () => { quakePlayback.scrubbing = false; onScrub(); });
  }
  quakePlayEl("quake-play-prev")?.addEventListener("click", () => stepQuake(1));
  quakePlayEl("quake-play-next")?.addEventListener("click", () => stepQuake(-1));
  quakePlayEl("quake-play-stop")?.addEventListener("click", () => {
    // 遡って見ているだけなら最新へ戻す。再生中・期間のモードなら詳細へ戻る（枠は閉じない）
    if (!quakePlayback.active && quakeBrowseKey) { resetQuakeBrowse(); return; }
    leaveQuakePlayMode();
  });
  quakePlayEl("quake-play-mode")?.addEventListener("click", () => {
    if (panel.classList.contains("is-playmode")) leaveQuakePlayMode(); else openQuakePlayPanel();
  });
  document.getElementById("quake-play-open")?.addEventListener("click", openQuakePlayPanel);
  quakePlayEl("quake-play-close")?.addEventListener("click", () => {
    const box = document.querySelector('[data-overlay="quakes"]');
    if (box?.checked) box.click(); else setQuakeLayer(false);
  });
  quakePlayEl("quake-play-japan")?.addEventListener("click", () => fitJapanForQuakes());
  // スマホでは期間の選択を折りたたんでおく（枠が地図を覆いすぎるため）。PC では常に出ていてこのボタンは隠れる
  quakePlayEl("quake-play-expand")?.addEventListener("click", () => {
    const expanded = panel.classList.toggle("is-expanded");
    quakePlayEl("quake-play-expand").setAttribute("aria-expanded", String(expanded));
    quakePlayEl("quake-play-expand").textContent = expanded ? "期間 ▴" : "期間 ▾";
  });
  const speedSel = quakePlayEl("quake-play-speed");
  if (speedSel && !speedSel.options.length) {
    QUAKE_SPEEDS.forEach(s => { const opt = document.createElement("option"); opt.value = s.key; opt.textContent = s.label; speedSel.appendChild(opt); });
    speedSel.value = "1d";
  }
  renderQuakePlayIdle();
})();
quakeWaveReady = true;

// ============================================================
// 🛣 県の被災箇所と復旧見込み（台風25号・全県・2026-10-02 事業主決定A）
// 千葉県の報道発表「県管理道路の被災箇所の状況と復旧見込み」（10/1現在・全面通行止め56区間）を
// pref-recovery-outlook.json（PDFから書き起こし・位置は県の位置図の✕印か町名の代表点）から読み、点と一覧にする。
// 解除は GitHub Actions の pipeline/build_pref_recovery.py が県の規制状況図の赤線と毎時突き合わせて記録する。
// 56区間はすべて南房総側（市原〜南房総）なので、ON にしたら区間が収まる範囲へ移る（戻るのは「印西市全域」）。
map.createPane("prefRecoveryPane");
map.getPane("prefRecoveryPane").style.zIndex = 463;
const prefRecoveryRenderer = L.svg({ pane: "prefRecoveryPane" });
const prefRecoveryLayer = L.layerGroup();
let prefRecoveryData = null;
const PREF_RECOVERY_COLORS = { large: "#dc2626", medium: "#ea580c", small: "#2563eb", cleared: "#6b7280" };
const PREF_RECOVERY_LABEL = { large: "大規模（復旧まで1か月以上）", medium: "中規模（復旧まで1か月程度）", small: "小規模（復旧まで1〜3週間程度）" };

function prefRecoveryPoint(it) {
  if (it.mark && Number.isFinite(it.mark.lat)) return [it.mark.lat, it.mark.lon];
  if (Number.isFinite(it.lat)) return [it.lat, it.lon];
  return null;
}

function prefRecoveryWhere(it) {
  return it.mark && Number.isFinite(it.mark.lat)
    ? "県の位置図の✕印から読んだ位置（数百mの誤差）"
    : "町名の代表点（被災箇所そのものではなく、数百m〜数kmずれる）";
}

function formatPrefRecoveryTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
}

// 通行止めの期間と県PDFのページ（2026-10-08 事業主決定）。
// closedFrom（通行止めの開始日）は 2026年9月22日の大雨を起点にした扱いで、県が区間ごとに出した日ではない。
// firstSeen（県の発表で確認した日）とは別の情報なので、文言を分けて出す。日数は JST の0時どうしで数える。
// 県の写真は転載できない（県サイトの利用規約）ので、画像は載せず PDF の該当ページへのリンクだけにする。
function prefRecoveryDayMs(ymd) {
  const p = String(ymd || "").slice(0, 10).split("-");
  if (p.length !== 3) return null;
  const t = new Date(`${p[0]}-${p[1]}-${p[2]}T00:00:00+09:00`).getTime();
  return Number.isNaN(t) ? null : t;
}
function prefRecoveryMonthDay(ymd) {
  const p = String(ymd || "").slice(0, 10).split("-");
  return prefRecoveryDayMs(ymd) === null ? "" : `${Number(p[1])}/${Number(p[2])}`;
}
// 解除した日（JST）。県の発表で解除なら clearedDate、図で判定した解除は clearedAt（時刻付き）の日付
function prefRecoveryClearedDay(it) {
  if (prefRecoveryDayMs(it.clearedDate) !== null) return String(it.clearedDate).slice(0, 10);
  const t = it.clearedAt ? new Date(it.clearedAt) : null;
  return t && !Number.isNaN(t.getTime()) ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(t) : "";
}
// kind: "popup"（吹き出しの文）か "row"（一覧の短い文）。closedFrom が無い区間は開始日不明
function prefRecoveryPeriod(it, kind) {
  const row = kind === "row";
  const from = prefRecoveryDayMs(it.closedFrom);
  if (from === null) {
    const seen = prefRecoveryMonthDay(it.firstSeen);
    return row ? "開始日不明" : `通行止めの開始日：不明${seen ? `（県の発表に${seen}から掲載）` : ""}`;
  }
  const fromText = prefRecoveryMonthDay(it.closedFrom);
  if (it.status === "cleared") {
    const endDay = prefRecoveryClearedDay(it);
    const end = prefRecoveryDayMs(endDay);
    if (end === null) return row ? `${fromText}〜解除` : `通行止め：${fromText}〜解除`;
    const days = Math.round((end - from) / 86400000);
    const range = `${fromText}〜${prefRecoveryMonthDay(endDay)}`;
    return row ? range : `通行止め：${range}${days >= 0 ? `（${days}日間）` : ""}`;
  }
  const today = prefRecoveryDayMs(todayJst());
  const days = today === null ? -1 : Math.round((today - from) / 86400000);
  if (row) return days >= 0 ? `${fromText}〜継続中（${days}日）` : `${fromText}〜継続中`;
  return days >= 0 ? `通行止め：${fromText}から${days}日・継続中` : `通行止め：${fromText}から・継続中`;
}
// 吹き出しの期間の2行。開始日が不明な区間は1行目に掲載日を含めるので、「県の発表で確認」は足さない
function prefRecoveryPeriodHtml(it, doubt) {
  const seen = prefRecoveryMonthDay(it.firstSeen);
  const known = prefRecoveryDayMs(it.closedFrom) !== null;
  // 「判定できず」の区間は、日数だけ毎日増える「継続中」と言い切らない
  const text = doubt ? prefRecoveryPeriod(it, "popup").replace("・継続中", "・継続中かは要確認") : prefRecoveryPeriod(it, "popup");
  return `<div class="detail-meta">${escapeHtml(text)}</div>${known && seen ? `<div class="detail-meta">県の発表で確認：${escapeHtml(seen)}</div>` : ""}`;
}
// この区間の写真と位置図がある県PDFのページ。pdfPage は pdfPagesFor の版のページ番号なので、県が版を替えて
// source.pdf が別のファイルになったら（毎時の自動反映が差し替える）ページ番号は信用せず、PDF全体へのリンクに戻す
function prefRecoveryPdfLink(it, src) {
  const base = src.pdf || "";
  const sameVersion = !!(prefRecoveryData && prefRecoveryData.pdfPagesFor && prefRecoveryData.pdfPagesFor === base);
  const page = sameVersion && Number.isInteger(it.pdfPage) && it.pdfPage > 0 ? it.pdfPage : null;
  return page
    ? { href: `${base}#page=${page}`, label: `この区間の写真と位置図（県のPDF p.${page}）` }
    : { href: base, label: "写真と位置図（PDF）" };
}

function prefRecoveryPopup(it, src, flags) {
  const cleared = it.status === "cleared";
  const color = cleared ? PREF_RECOVERY_COLORS.cleared : PREF_RECOVERY_COLORS[it.scale];
  const f = flags || {};
  const doubt = !cleared && (f.unknown || f.overdue);
  const pdf = prefRecoveryPdfLink(it, src);
  return `
    <div class="popup-title">${escapeHtml(it.road)}（${escapeHtml(it.routeNo)}）</div>
    <div class="shelter-popup-badges">
      <span class="badge" style="background:${color};color:#fff">${cleared ? "規制解除（県の図から赤線が消えた）" : escapeHtml(it.work)}</span>
      ${doubt ? `<span class="badge red">${f.unknown ? "いま規制中かは判定できません" : "復旧見込みを大きく過ぎています"}・県の発表で確認</span>` : ""}
    </div>
    ${f.unknown ? `<div class="detail-meta">${escapeHtml((f.reasons || []).join("／"))}</div>` : ""}
    <div>${escapeHtml(it.municipality)}${escapeHtml(it.place)}</div>
    <div class="detail-meta">復旧見込：${escapeHtml(it.outlook)}（${escapeHtml(PREF_RECOVERY_LABEL[it.scale] || it.scale)}）／日交通量 ${escapeHtml(it.traffic || "-")}</div>
    ${prefRecoveryPeriodHtml(it, !cleared && f.unknown)}
    ${cleared ? (it.clearedBy === "announced" ? `<div class="detail-meta">解除：県の発表（${escapeHtml(it.clearedDate || "")}に通行止め解除・県のPDFに記載）</div>` : `<div class="detail-meta">解除：${escapeHtml(it.clearedFigure || formatPrefRecoveryTime(it.clearedAt))}の県の規制状況図から赤線が消えた（CBIの判定・県の発表ではありません）</div>`) : `<div class="detail-meta">判定：${escapeHtml(it.watch || "未判定")}${Number.isFinite(it.nearestRedLineM) ? `・赤線まで約${escapeHtml(String(it.nearestRedLineM))}m` : ""}</div>`}
    <div class="detail-meta">位置：${escapeHtml(prefRecoveryWhere(it))}</div>
    <a href="${escapeHtml(src.url)}" target="_blank" rel="noreferrer">出典: 千葉県の発表（${escapeHtml(src.asOf)}現在）</a>・<a href="${escapeHtml(pdf.href)}" target="_blank" rel="noreferrer">${escapeHtml(pdf.label)}</a>
  `;
}

// 「とっくに解除されていたのに規制中のまま」を防ぐ（2026-10-02 事業主指示）。
// 次のどれかなら「規制中」と断言せず「判定できず（県の発表で確認）」に切り替える：
//  ①県の規制状況図が2日以上更新されていない ②判定が止まっている ③県が発表PDF（一覧そのもの）を更新した
// さらに、復旧見込みの期間を2倍以上過ぎても規制中の区間には「見込み超過・要確認」を付ける
const PREF_RECOVERY_STALE_H = 48;
function prefRecoveryOutlookDays(outlook) {
  const m = String(outlook || "").match(/(\d+)\s*(週間|カ月|か月|ヶ月)/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === "週間" ? 7 : 30);
}
function prefRecoveryStaleness(data) {
  const w = data.watch || {};
  const now = Date.now();
  const reasons = [];
  // 県の発表PDF（区間ごとの規制中／解除が載る）の時点。図が無くても、これが新しければ「規制中」と言える
  const annIso = (data.source || {}).asOfIso;
  const annAgeH = annIso ? (now - new Date(annIso).getTime()) / 3600000 : Infinity;
  const annFresh = annAgeH <= PREF_RECOVERY_STALE_H;
  const asOf = w.lastSuccessAsOfIso || w.asOfIso;
  const figAgeH = asOf ? (now - new Date(asOf).getTime()) / 3600000 : Infinity;
  const ageH = Math.min(figAgeH, annAgeH);
  if (!annFresh) {
    if (!asOf) reasons.push("まだ県の規制状況図で判定していません");
    else if (figAgeH > PREF_RECOVERY_STALE_H) reasons.push(`県の規制状況図が${Math.floor(figAgeH / 24)}日間更新されていません（最後の図 ${w.asOf || ""}）`);
    if (w.judgeStoppedSince) reasons.push(`解除の判定が止まっています（${formatPrefRecoveryTime(w.judgeStoppedSince)}から・${w.message || "図を読めない"}）`);
  }
  if (w.press && w.press.updatedDetectedAt) reasons.push(`県が発表PDF（復旧見込みの一覧）を更新しました（${formatPrefRecoveryTime(w.press.updatedDetectedAt)}に検知）。この一覧は${(data.source || {}).asOf || ""}現在の版のままです`);
  if (w.press && w.press.missingSince) reasons.push("県の発表PDFがページから消えています");
  // 発表PDFの自動読み取り（press_cards.py）が、一覧にない区間・PDFから消えた区間を見つけたとき
  const pa = w.pressAuto || {};
  const mcCheck = w.mapCheck || {};
  const odd = [...(pa.unmatched || []), ...(pa.missing || []), ...(mcCheck.contradict || [])];
  if (pa.ok && odd.length) reasons.push(`県の発表PDFと一覧で食い違う区間があります（${odd.slice(0, 3).join("・")}${odd.length > 3 ? " ほか" : ""}）`);
  return { stale: reasons.length > 0, reasons, ageH };
}
function prefRecoveryOverdue(it, src) {
  if (it.status === "cleared") return false;
  const days = prefRecoveryOutlookDays(it.outlook);
  if (!days || !src.asOf) return false;
  const base = new Date(`${src.asOf}T00:00:00+09:00`).getTime();
  return Date.now() > base + days * 2 * 86400000;
}

function renderPrefRecovery() {
  prefRecoveryLayer.clearLayers();
  const status = document.getElementById("pref-recovery-status");
  const list = document.getElementById("pref-recovery-list");
  const data = prefRecoveryData;
  if (!data || !Array.isArray(data.items)) return;
  const src = data.source || {};
  const items = data.items;
  const active = items.filter(it => it.status !== "cleared");
  const cleared = items.filter(it => it.status === "cleared");
  const staleness = prefRecoveryStaleness(data);
  const unknown = staleness.stale;
  items.forEach(it => {
    const pos = prefRecoveryPoint(it);
    if (!pos) return;
    const isCleared = it.status === "cleared";
    const color = isCleared ? PREF_RECOVERY_COLORS.cleared : PREF_RECOVERY_COLORS[it.scale] || "#64748b";
    const overdue = prefRecoveryOverdue(it, src);
    // 位置の誤差を破線の円で示す（✕印＝約400m・町名の代表点＝約1.5km）。被災箇所そのものではないことが見て分かるように
    const hasMark = Boolean(it.mark && Number.isFinite(it.mark.lat));
    prefRecoveryLayer.addLayer(L.circle(pos, {
      renderer: prefRecoveryRenderer, pane: "prefRecoveryPane", interactive: false,
      radius: hasMark ? 400 : 1500, color, weight: 1, dashArray: "4 6", opacity: 0.6, fillColor: color, fillOpacity: 0.06
    }));
    // スマホ（指）では点を大きくして押しやすく（2026-10-02 事業主の実機「点を押しても詳細が見れない」）
    const touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    const baseR = isCleared ? 6 : (it.scale === "large" ? 9 : 7);
    // 判定できない・見込み超過の区間は塗りを薄くして「規制中」に見せない
    const doubtful = !isCleared && (unknown || overdue);
    const marker = L.circleMarker(pos, {
      renderer: prefRecoveryRenderer, pane: "prefRecoveryPane",
      radius: baseR + (touch ? 5 : 0), color: doubtful ? color : "#fff", weight: doubtful ? 2 : 1.5, dashArray: doubtful ? "3 3" : null,
      fillColor: color, fillOpacity: isCleared ? 0.55 : (doubtful ? 0.25 : 0.9)
    });
    marker.bindPopup(prefRecoveryPopup(it, src, { unknown, overdue, reasons: staleness.reasons }));
    marker.bindTooltip(`${it.routeNo} ${it.municipality}${it.place}`, { direction: "top", offset: [0, -8], className: "quake-label" });
    marker._prefRecoveryId = it.id;
    prefRecoveryLayer.addLayer(marker);
  });
  const watch = data.watch || {};
  const overdueN = active.filter(it => prefRecoveryOverdue(it, src)).length;
  if (status) status.textContent = unknown
    ? `判定できず（${active.length}区間・県の発表で確認）`
    : `規制中 ${active.length}・解除 ${cleared.length}（県の図 ${watch.asOf || "未判定"}で判定）${overdueN ? `・見込み超過 ${overdueN}` : ""}`;
  if (!list) return;
  const group = (label, scale) => {
    const rows = active.filter(it => it.scale === scale);
    if (!rows.length) return "";
    return `<div class="prr-group"><div class="prr-head"><span class="prr-dot" style="background:${PREF_RECOVERY_COLORS[scale]}"></span>${escapeHtml(label)} <span class="cnt">${rows.length}</span></div>${rows.map(rowHtml).join("")}</div>`;
  };
  const rowHtml = it => `
    <div class="prr-row${it.status === "cleared" ? " is-cleared" : ""}${it.status !== "cleared" && (unknown || prefRecoveryOverdue(it, src)) ? " is-doubtful" : ""}">
      <div class="prr-main"><strong>${escapeHtml(it.routeNo)} ${escapeHtml(it.road)}</strong> ${escapeHtml(it.municipality)}${escapeHtml(it.place)}</div>
      <div class="prr-sub">${it.status === "cleared" ? (it.clearedBy === "announced" ? `✅ 解除（県の発表・${escapeHtml(it.clearedDate || "")}）` : `✅ 解除（${escapeHtml(it.clearedFigure || formatPrefRecoveryTime(it.clearedAt))}の図）`) : `${escapeHtml(it.work)}・復旧見込 ${escapeHtml(it.outlook)}`}・${escapeHtml(prefRecoveryPeriod(it, "row"))}${it.mark ? "" : "・位置は町名"}${it.status !== "cleared" && unknown ? "・<strong>判定できず</strong>" : ""}${it.status !== "cleared" && !unknown && prefRecoveryOverdue(it, src) ? "・<strong>見込み超過・要確認</strong>" : ""}
        ${prefRecoveryPoint(it) ? `<button type="button" class="prr-focus" data-pref-recovery-focus="${escapeHtml(it.id)}">地図で見る</button>` : ""}</div>
    </div>`;
  list.innerHTML = `
    ${unknown ? `<p class="road-closures-note prr-warn"><strong>⚠ いま規制中かどうか判定できません。</strong>${escapeHtml(staleness.reasons.join("。"))}。最新は<a href="${escapeHtml(src.url || "#")}" target="_blank" rel="noreferrer">県の発表</a>と<a href="https://www.pref.chiba.lg.jp/doukan/douroiji/kiseijyouhou.html" target="_blank" rel="noreferrer">県の通行規制情報</a>で確認してください。</p>` : ""}
    <p class="road-closures-note">千葉県の発表（${escapeHtml(src.asOf || "")}現在・<a href="${escapeHtml(src.url || "#")}" target="_blank" rel="noreferrer">報道発表</a>）の${items.length}区間を、県のPDFの区間カードからCBIが毎時自動で読み取ったもの（CBIの整理であり県の発表そのものではありません）。すべて市原〜南房総で、<strong>印西市周辺の区間はありません</strong>。規制中・解除は県のPDFの記載に従います。通行止めの開始日は、県の発表「全面通行止め箇所の推移」の起点である${escapeHtml(data.event && data.event.closedFrom ? prefRecoveryMonthDay(data.event.closedFrom) : "9/22")}（大雨の日）としてCBIが置いたもので、区間ごとの開始日は県の資料にありません。位置は県の位置図の印（◎大規模・●中規模・▲小規模。${items.filter(it => it.mark && it.status !== "cleared").length}区間）か町名の代表点で、数百mほどの誤差があります。</p>
    ${group(PREF_RECOVERY_LABEL.large, "large")}${group(PREF_RECOVERY_LABEL.medium, "medium")}${group(PREF_RECOVERY_LABEL.small, "small")}
    ${cleared.length ? `<div class="prr-group"><div class="prr-head"><span class="prr-dot" style="background:${PREF_RECOVERY_COLORS.cleared}"></span>解除された区間 <span class="cnt">${cleared.length}</span></div>${cleared.map(rowHtml).join("")}</div>` : ""}
    <p class="road-closures-note">最終確認 ${escapeHtml(formatPrefRecoveryTime(watch.checkedAt))}${watch.figures ? `・読めた図 ${watch.figures.filter(f => f.ok).length}/${watch.figures.length}` : ""}。最新は県の発表と現地の表示で確認してください。</p>
  `;
}

function setPrefRecoveryLayer(checked) {
  const status = document.getElementById("pref-recovery-status");
  const list = document.getElementById("pref-recovery-list");
  if (!checked) {
    map.removeLayer(prefRecoveryLayer);
    if (list) list.hidden = true;
    if (status) status.textContent = "ONにすると読み込みます";
    return;
  }
  prefRecoveryLayer.addTo(map);
  if (list) list.hidden = false;
  if (status) status.textContent = "読み込み中…";
  fetch(`./pref-recovery-outlook.json?_=${Date.now()}`, { cache: "no-store" })
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then(data => {
      prefRecoveryData = data;
      renderPrefRecovery();
      const pts = data.items.map(prefRecoveryPoint).filter(Boolean);
      if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [24, 24] });
    })
    .catch(error => {
      if (status) status.textContent = "読み込めませんでした";
      if (list) list.innerHTML = `<p class="road-closures-note">一覧を読み込めませんでした（${escapeHtml(error?.message || "不明")}）。<a href="https://www.pref.chiba.lg.jp/doukan/press/2026/1002fukkyumitoshi.html" target="_blank" rel="noreferrer">県の発表</a>を確認してください。</p>`;
    });
}

document.getElementById("pref-recovery-list")?.addEventListener("click", event => {
  const btn = event.target.closest("[data-pref-recovery-focus]");
  if (!btn || !prefRecoveryData) return;
  const it = prefRecoveryData.items.find(x => x.id === btn.dataset.prefRecoveryFocus);
  const pos = it && prefRecoveryPoint(it);
  if (!pos) return;
  // 町の縮尺（13）に固定する。拡大しすぎると、町名の代表点や位置図から読んだ点が「畑の真ん中」に見えてしまう
  map.setView(pos, 13);
  prefRecoveryLayer.eachLayer(l => { if (l._prefRecoveryId === it.id) l.openPopup(); });
  // スマホでは一覧が地図の下にあり、押しても地図が見えない（2026-10-02 事業主の実機）。地図まで画面を戻す
  document.getElementById("map-pane")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

// 最初の画面は冠水の情報だけにする（2026-09-21 中司さんの実機指摘）。開いた直後に
// 避難所55施設のピン・被害候補のピン・洪水浸水想定の赤い面が全部出ていて、地図そのものが
// 読めなかった。浸水想定と避難所は「🌊 浸水の想定」「🏫 避難所」のボタン（プリセット）か
// レイヤー一覧からONにする。
// ⚠ ここはファイル末尾でなければならない。kansuiLayer・passedRoadsLayer は const で
// 後方に宣言されており、上の初期化ブロック（baseLayers.pale.addTo あたり）で呼ぶと
// 「Cannot access 'kansuiLayer' before initialization」でページ全体の初期化が止まる。
// ⚠ 2026-10-24 から、最初に出す層は用途の入口（このファイル末尾の VIEWS）が決める。index.html の checked は
// boundary だけ（kansui・passedRoads・snsRoads の checked は外した）。「↺ 最初の表示」も VIEWS を見る。
(function initInitialOverlays() {
  document.querySelectorAll("[data-overlay]").forEach(input => {
    if (!input.checked) return;
    const name = input.dataset.overlay;
    // 既定でONのうち、boundary は上の初期化で addTo 済み
    if (name === "boundary") return;
    toggleOverlay(name, true);
  });
  // 「見たいもの」の最初のボタンを押した状態で開く。いま何が出ているのかを分かるようにする
  // （2026-09-21 中司さんの指示）。applyPreset は呼ばない（チェックは上で入れ終えており、
  // 左パネルの開閉とスクロールまで動かす必要がないため）
  syncTogglePresets();
  // 「見たいもの」は横スクロールの行なので、選んでいるボタンが画面外から始まらないようにする
  // （2026-09-21 実機で、右端の「いまの雨・土砂災害」だけが見えている状態になっていた）
  document.querySelector(".preset-items")?.scrollTo?.({ left: 0 });
  // 右メニューは既定で畳む（常時展開に設定した項目だけ開く）。PRESETS が宣言済みのここで初期化する
  initRightAccordion();
})();

// ─────────────────────────────────────────────────────────────
// 用途の入口（2026-10-24 事業主指示「スマホで使いにくい」）
// 開いたら最初に「何を見るか」を選び、その情報だけの地図を画面いっぱいに出す。
//  - 入口の画面は index.html の #view-gate。選んだ用途は body[data-view]（all／rain／fire／quake／road／infra）に入る。
//    入口を出している間は data-view="gate"。index.html の先頭のスクリプトも同じ用途名を使う（変えるときは両方）。
//  - 用途ごとの初期の層は下の VIEWS。ここで入れ替えるので、index.html の checked は boundary だけ。
//    （以前の「checked／initInitialOverlays／PRESETS.reset の3か所そろえ」は、reset が VIEWS を見る形になったので不要）
//  - 通れた道・通れない道の線（kansui・passedRoads）と、その記録のボタン・凡例は rain の用途だけ（事業主指示）。
//    どの要素をどの用途で出すかは、各要素の data-views（空白区切り）。印の無い要素はどの用途でも出す。
//  - ⚠ ここはファイル末尾でなければならない（initInitialOverlays と同じ理由：後方の const を使う）。
// ─────────────────────────────────────────────────────────────
const VIEWS = {
  // 「まとめて見る」＝これまでの全部入りの画面。冠水の線は rain だけにしたので、役所の通行止めと雨雲を初期に出す
  all: { label: "🗺 まとめて見る", layers: ["boundary", "rainNowcast", "roadClosures", "prefKisei"] },
  // 2026-10-25 外部レビュー：避難は最上位の目的。避難所のピン（市の公式データ・取れないときは予備の静的データ）だけを出し、
  // 「浸水の想定」ボタンで想定区域を重ねられる
  shelter: { label: "🏫 避難・避難所", layers: ["boundary", "shelters"] },
  // 2026-11-10：入るたびに、いまの雨量（周辺4か所のアメダス）に合わせて通れない道・通れた道を出す（enterRainNow）
  rain: { label: "🌧 雨・冠水・浸水・土砂", layers: ["boundary", "rainNowcast", "kansui", "passedRoads", "snsRoads"], onShow: () => enterRainNow() },
  // SNSの通行情報（snsRoads）は 2026-10-24 事業主指示で通行止めの用途にも出す（通れた/通れない系だが、役所の発表を補う情報として）
  road: { label: "🚧 通行止め", layers: ["boundary", "roadClosures", "prefKisei", "snsRoads"] },
  // 2026-12-22 雪の日・事業主「通行止めではない」：凍結・積雪は通行止めと分けて専用の用途に。中身は ice-reports.js（あとで切り分けられるように）
  ice: { label: "🧊 凍結道路", layers: ["boundary", "iceReports"] },
  fire: { label: "🔥 消防", layers: ["boundary", "fireMail", "fireAccident"] },
  quake: { label: "🌍 地震", layers: ["boundary", "quakes"], onEnter: () => focusQuakeOnPress() },
  infra: { label: "⚡ 停電・鉄道", layers: ["boundary", "teiden", "railStatus", "railway"] },
  // 2026-11-02 事業主指示：自然災害以外（通信・金融・サイバー）。印西市の地図に置ける位置の発表は無いので、層は境界だけ。
  // 中身は地図の上の枠 #cyber-panel（公的な2件を自動取得・そのほかはリンクだけ）。入るたびに最新を読み直す（onShow）
  cyber: { label: "🛡 通信・金融・サイバー", layers: ["boundary"], onShow: () => loadCyberPanel() }
};
var currentView = null;

// 「↺ 最初の表示」が戻る層（applyPreset の reset が呼ぶ）。用途が決まっていなければ null＝従来の PRESETS.reset.on
function viewLayers() {
  return VIEWS[currentView]?.layers || null;
}

// ─────────────────────────────────────────────────────────────
// 🛡 通信・金融・サイバー（2026-11-02）
// pipeline/build_cyber_status.py が GitHub Actions（cyber-status.yml）で cyber-status.json に書く。
// 携帯4社の通信障害は15分ごと、公的な発表（JPCERT/CC・総務省・金融庁など）は3時間ごと。そのほかの事業者・団体は公式ページへのリンクだけ。
// ⚠ 取れていない情報を「問題なし」に見せない：読めなかったときは赤で「取得できません」と出し、前回の分は「前回取得分」と添える。
// ⚠ 障害とサイバー攻撃は別。原因はここで判断せず、発表の見出しのとおりに出す。
// ─────────────────────────────────────────────────────────────
const CYBER_LINKS = {
  carriers: [
    { label: "ドコモ：重要なお知らせ（通信障害等）", url: "https://www.docomo.ne.jp/info/network/" },
    { label: "ドコモ：通信状況（地域別）", url: "https://www.docomo.ne.jp/info/status/" },
    { label: "au：通信障害等に関するお知らせ", url: "https://www.au.com/information/notice_mobile/network/" },
    { label: "ソフトバンク：障害情報", url: "https://www.softbank.jp/mobile/info/personal/important/" },
    { label: "楽天モバイル：お知らせ", url: "https://network.mobile.rakuten.co.jp/information/" }
  ],
  finance: [
    { label: "全銀ネット：お知らせ（全銀システム）", url: "https://www.zengin-net.jp/announcement/" },
    { label: "金融庁", url: "https://www.fsa.go.jp/" },
    { label: "日本取引所グループ", url: "https://www.jpx.co.jp/" }
  ],
  cyber: [
    { label: "NICTER（NICT のサイバー攻撃観測）", url: "https://www.nicter.jp/" },
    { label: "警察庁 サイバー警察局", url: "https://www.npa.go.jp/bureau/cyber/" },
    { label: "内閣サイバーセキュリティセンター", url: "https://www.cyber.go.jp/" },
    { label: "Cloudflare Radar（国単位のネット障害）", url: "https://radar.cloudflare.com/outage-center" }
  ]
};
var cyberLoadedAt = 0;
var cyberLoading = false;

function cyberSafeUrl(url) {
  return /^https:\/\//.test(String(url || "")) ? String(url) : "#";
}

function cyberMd(iso) {   // "2026-10-29T15:43+09:00" → "10/29"
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[2])}/${Number(m[3])}` : "";
}

function cyberCheckedText(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "確認時刻不明";
  return d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function cyberLinkList(items) {
  return `<ul class="cyber-links">${items.map(item => `<li><a href="${escapeHtml(cyberSafeUrl(item.url))}" target="_blank" rel="noreferrer">${escapeHtml(item.label)}</a></li>`).join("")}</ul>`;
}

// 取得の状態を1行にする。ok でなければ赤、24時間以上確認できていなければ橙
function cyberStatusLine(src) {
  if (!src) return `<p class="cyber-state is-bad">取得できません（データがありません）</p>`;
  if (!src.ok) {
    const last = src.lastSuccessAt ? `最後に読めたのは ${escapeHtml(cyberCheckedText(src.lastSuccessAt))}` : "まだ一度も読めていません";
    return `<p class="cyber-state is-bad">取得できません（${last}）。下は前回取得分です。公式ページで確認してください。</p>`;
  }
  const ageH = (Date.now() - new Date(src.lastSuccessAt).getTime()) / 3600000;
  if (ageH > 24) return `<p class="cyber-state is-warn">最終確認 ${escapeHtml(cyberCheckedText(src.lastSuccessAt))}（24時間以上前です）</p>`;
  return `<p class="cyber-state">最終確認 ${escapeHtml(cyberCheckedText(src.lastSuccessAt))}</p>`;
}

// 総務省の事故の一覧の継続時間（22d18h30m）を日本語にする。読めない形は原文のまま
function cyberDuration(text) {
  const s = String(text || "");
  return /^\D*\d+[dhm]/.test(s) ? s.replace(/(\d+)d/g, "$1日").replace(/(\d+)h/g, "$1時間").replace(/(\d+)m/g, "$1分") : s;
}

// 日付・（分類）・見出しリンクの一覧（ドコモ・金融庁）。items が無いときは emptyText
function cyberFeedListHtml(items, emptyText, withCategory) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return `<p class="cyber-muted">${escapeHtml(emptyText)}</p>`;
  return `<ul class="cyber-list">${list.map(item => `
      <li><span class="cyber-date">${escapeHtml(cyberMd(item.date))}</span>
        ${withCategory && item.category ? `<span class="cyber-kind">${escapeHtml(item.category)}</span>` : ""}
        <a href="${escapeHtml(cyberSafeUrl(item.url))}" target="_blank" rel="noreferrer">${escapeHtml(item.title)}</a></li>`).join("")}</ul>`;
}

function cyberIncidentsHtml(so) {
  const items = Array.isArray(so?.incidents?.items) ? so.incidents.items : [];
  if (so && so.incidentsOk === false) {
    return `<p class="cyber-state is-bad">事故の一覧（Excel）を取得できません。${items.length ? "下は前回取得分です。" : ""}総務省のページで確認してください。</p>${items.length ? cyberIncidentListHtml(items) : ""}`;
  }
  return items.length ? cyberIncidentListHtml(items) : `<p class="cyber-muted">表示できる事故がありません。</p>`;
}

function cyberIncidentListHtml(items) {
  return `<ul class="cyber-incidents">${items.map(item => {
    const link = /^https:\/\//.test(item.refUrl || "") ? `<a href="${escapeHtml(item.refUrl)}" target="_blank" rel="noreferrer">資料（PDF）</a>` : "";
    const meta = [
      item.duration ? `継続 ${cyberDuration(item.duration)}` : "",
      item.users ? `影響 ${item.users}` : ""
    ].filter(Boolean).map(escapeHtml).join("／");
    return `<li>
        <div class="cyber-inc-head"><strong>${escapeHtml(item.operator || "（事業者名の記載なし）")}</strong>
          <span class="cyber-kind">${escapeHtml(item.year || "")}</span>
          ${item.serious === "要" ? `<span class="cyber-kind is-serious">重大な事故</span>` : item.serious === "否" ? `<span class="cyber-kind">重大な事故には該当せず</span>` : ""}
          ${item.cause ? `<span class="cyber-kind">${escapeHtml(item.cause)}</span>` : ""}</div>
        <div class="cyber-inc-when">${escapeHtml(item.occurred || "発生日時の記載なし")}${meta ? `　${meta}` : ""}</div>
        ${item.summary ? `<div class="cyber-inc-sum">${escapeHtml(item.summary)}</div>` : ""}
        ${link ? `<div class="cyber-inc-link">${link}</div>` : ""}
      </li>`;
  }).join("")}</ul>`;
}

// 携帯4社の通信障害（2026-12-24 事業主指示）。判定は pipeline/carrier_watch.py。ここは出すだけ
const CARRIER_STALE_MS = 2 * 60 * 60 * 1000;   // 見張りが止まっているときに、古い「発生中」を帯に出し続けない
const CARRIER_PANEL_STALE_MS = 4 * 60 * 60 * 1000;   // 平常時は変化がないと約3時間ごとにしか書き直さないので、枠の「古い」はここから
const CARRIER_CLOSED_KEY = "cbiCarrierAlertClosed";

function carrierClockText(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" });
}

function carrierIsFresh(carriers, limit = CARRIER_STALE_MS) {
  return Date.now() - new Date(carriers?.checkedAt).getTime() < limit;
}

function carrierBasisText(item) {
  const news = Number(item.reportCount) > 0 ? `報道${Number(item.reportCount)}件` : "";
  if (item.basis === "official") return "会社の公式のお知らせ";
  if (item.basis === "both") return `公式のお知らせと${news || "報道"}`;
  return news || "報道";
}

// 報道を確かめている配信元の名前（cyber-status.json の carriers.newsFeeds。読む先は pipeline/carrier_watch.py の NEWS_FEEDS）
function carrierNewsFeedsText(carriers) {
  const feeds = Array.isArray(carriers?.newsFeeds) ? carriers.newsFeeds : [];
  if (!feeds.length) return "";
  const names = feeds.map(feed => `${escapeHtml(feed.source || "")}${feed.ok ? "" : "（いま読めません）"}`).join("・");
  return `報道は ${names} の新着一覧で確かめ、記事の題は載せずにリンクだけを出します。`;
}

function carrierEvidenceLinks(item) {
  return (Array.isArray(item.evidence) ? item.evidence : []).slice(0, 3).map(ev =>
    `<a href="${escapeHtml(cyberSafeUrl(ev.url))}" target="_blank" rel="noreferrer" title="${escapeHtml(ev.title || "")}">${escapeHtml(ev.source || "根拠")}${ev.type === "official" ? "のお知らせ" : "の記事"} ↗</a>`).join("");
}

function carrierClosedIds() {
  try {
    const list = JSON.parse(localStorage.getItem(CARRIER_CLOSED_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

var carrierData = null;
var carrierClosedNow = [];   // localStorage が使えないブラウザでも、閉じたものはこの画面では出さない

function renderCarrierAlert() {
  const closed = new Set([...carrierClosedIds(), ...carrierClosedNow]);
  const fresh = carrierData && carrierIsFresh(carrierData);
  const items = (fresh && Array.isArray(carrierData.items) ? carrierData.items : [])
    .filter(item => item.state === "発生中" && !closed.has(item.eventId));
  const html = items.map(item => `
    <div class="carrier-alert-row">
      <div class="carrier-alert-text"><strong>⚠ ${escapeHtml(item.name)}で通信障害が起きているようです</strong>（${escapeHtml(carrierBasisText(item))}・${escapeHtml(carrierClockText(carrierData.checkedAt))}時点）
        <span class="carrier-alert-links">${carrierEvidenceLinks(item)}</span></div>
      <button type="button" class="carrier-alert-close" data-event="${escapeHtml(item.eventId)}" aria-label="${escapeHtml(item.name)}の通信障害の帯を閉じる">✕</button>
    </div>`).join("");
  let changed = false;
  ["carrier-alert-gate", "carrier-alert-app"].forEach(id => {
    const node = document.getElementById(id);
    if (!node || node.dataset.html === html) return;
    node.dataset.html = html;
    node.innerHTML = html;
    node.hidden = !html;
    changed = true;
  });
  if (changed) { syncViewChrome(); scheduleMapResize(); }   // 帯の分だけ地図の高さを測り直す
}

async function loadCarrierAlert() {
  try {
    const res = await fetch("cyber-status.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    carrierData = (await res.json())?.carriers || null;
  } catch (error) {
    console.warn("通信障害の状況の読み込みに失敗:", error);   // 前に読めた分があれば残す（2時間で消える）
  }
  renderCarrierAlert();
}

function initCarrierAlert() {
  document.addEventListener("click", event => {
    const button = event.target.closest?.(".carrier-alert-close");
    if (!button) return;
    carrierClosedNow.push(button.dataset.event);
    try { localStorage.setItem(CARRIER_CLOSED_KEY, JSON.stringify([...carrierClosedIds(), button.dataset.event].slice(-20))); } catch { /* 保存できなくても閉じる */ }
    renderCarrierAlert();
  });
  loadCarrierAlert();
  setInterval(loadCarrierAlert, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loadCarrierAlert(); });
}

function carrierPanelHtml(data) {
  const carriers = data?.carriers;
  const press = data?.soumuPress;
  const items = Array.isArray(carriers?.items) ? carriers.items : [];
  const fresh = carrierIsFresh(carriers, items.some(item => item.state === "発生中") ? CARRIER_STALE_MS : CARRIER_PANEL_STALE_MS);
  const checked = !items.length ? `<p class="cyber-state is-bad">取得できません（データがありません）</p>`
    : fresh ? `<p class="cyber-state">最終確認 ${escapeHtml(cyberCheckedText(carriers.checkedAt))}</p>`
      : `<p class="cyber-state is-warn">最終確認 ${escapeHtml(cyberCheckedText(carriers.checkedAt))}（しばらく更新されていません。下は古い状況です）</p>`;
  const list = items.map(item => {
    const stateText = item.state === "発生中" ? "発生中" : item.state === "復旧" ? "復旧"
      : item.officialOk ? "公式の掲載なし" : "確認できません";
    const stateClass = item.state === "発生中" ? "is-active" : item.state === "復旧" ? "is-recovered" : item.officialOk ? "" : "is-unknown";
    const basis = item.state === "発生中" ? `（${escapeHtml(carrierBasisText(item))}・${escapeHtml(cyberCheckedText(item.firstSeenAt))}に確認）` : "";
    return `<li>
      <div class="cyber-carrier-head"><strong>${escapeHtml(item.name)}</strong> <span class="cyber-carrier-state ${stateClass}">${stateText}</span> ${basis}</div>
      ${item.state !== "なし" ? `<ul class="cyber-list">${(item.evidence || []).map(ev => ev.title
        ? `<li><a href="${escapeHtml(cyberSafeUrl(ev.url))}" target="_blank" rel="noreferrer">${escapeHtml(ev.title)}</a> <span class="cyber-date">${escapeHtml(ev.source || "")}</span></li>`
        // 報道の記事は題を持たない（各社が無断の転載を禁じているため、題は載せずリンクだけを出す。2026-12-24）
        : `<li><a href="${escapeHtml(cyberSafeUrl(ev.url))}" target="_blank" rel="noreferrer">${escapeHtml(ev.source || "報道")}の記事を開く ↗</a> <span class="cyber-date">${escapeHtml(cyberCheckedText(ev.date))}</span></li>`).join("")}</ul>` : ""}
      ${item.officialOk ? "" : `<p class="cyber-state is-bad">公式ページを自動で読めていません。下のリンクから確認してください。</p>`}
      <a class="cyber-carrier-link" href="${escapeHtml(cyberSafeUrl(item.pageUrl))}" target="_blank" rel="noreferrer">${escapeHtml(item.name)}の公式のお知らせ ↗</a>
    </li>`;
  }).join("");
  const pressItems = Array.isArray(press?.items) ? press.items : [];
  const pressHtml = pressItems.length ? `<ul class="cyber-list">${pressItems.map(item => `
      <li><span class="cyber-date">${escapeHtml(cyberMd(item.published))}</span>
        <a href="${escapeHtml(cyberSafeUrl(item.url))}" target="_blank" rel="noreferrer">${escapeHtml(item.title)}</a></li>`).join("")}</ul>`
    : `<p class="cyber-muted">直近の発表はありません。</p>`;
  return `
    <h3>📶 携帯4社の通信障害（15分ごとの自動確認）</h3>
    <p class="cyber-muted">状況に変化がないときの「最終確認」の書き直しは、約3時間ごとです。</p>
    ${checked}
    <ul class="cyber-carriers">${list}</ul>
    <p class="cyber-muted">${carriers?.newsEnabled
      ? `各社の公式のお知らせに掲載があるか、3時間以内に別々の会社の報道が2件以上あるときに「発生中」にします。${carrierNewsFeedsText(carriers)}`
      : "各社の公式のお知らせに、復旧していない掲載があるときに「発生中」にします。"}「公式の掲載なし」は、不具合がないことの保証ではありません。遅れや取りこぼしがあります。</p>
    <h3>📣 総務省の発表（電気通信の事故・行政指導）</h3>
    ${cyberStatusLine(press)}
    ${pressHtml}
    <p class="cyber-src">出典：総務省ホームページ「報道資料一覧」（題名と発表日だけを掲載）。過去の事故への発表を含み、いま起きている障害とは限りません。</p>`;
}

function renderCyberPanel(data, failed) {
  const body = document.getElementById("cyber-body");
  const sum = document.getElementById("cyber-sum-note");
  if (!body) return;
  const jp = data?.jpcert;
  const so = data?.soumu;
  const dc = data?.docomo;
  const fsa = data?.fsa;
  const anyBad = [jp, so, dc, fsa].some(src => src?.ok === false);
  const jpItems = Array.isArray(jp?.items) ? jp.items : [];
  const soReports = Array.isArray(so?.reports) ? so.reports : [];
  const down = carrierIsFresh(data?.carriers) ? (data.carriers.items || []).filter(item => item.state === "発生中").map(item => item.name) : [];
  if (sum) {
    sum.textContent = failed ? "取得できません" : down.length ? `${down.join("・")}で通信障害の情報` : anyBad ? "一部取得できません" : (jpItems[0] ? `最新の注意喚起 ${cyberMd(jpItems[0].date)}` : "");
    sum.classList.toggle("is-bad", Boolean(failed || anyBad || down.length));
  }
  const failBanner = failed ? `<p class="cyber-state is-bad">公的な発表の一覧を読み込めませんでした（${escapeHtml(failed)}）。下のリンクから公式ページで確認してください。</p>` : "";
  const jpHtml = jpItems.length ? `<ul class="cyber-list">${jpItems.map(item => `
      <li><span class="cyber-date">${escapeHtml(cyberMd(item.date))}</span>
        <span class="cyber-kind">${escapeHtml(item.kind || "")}${item.state ? `・${escapeHtml(item.state)}` : ""}</span>
        <a href="${escapeHtml(cyberSafeUrl(item.url))}" target="_blank" rel="noreferrer">${escapeHtml(item.title)}</a></li>`).join("")}</ul>` : `<p class="cyber-muted">表示できる注意喚起がありません。</p>`;
  const soHtml = soReports.length ? `<ul class="cyber-list">${soReports.map(item => `
      <li><span class="cyber-date">${escapeHtml(cyberMd(item.published))}</span>
        <a href="${escapeHtml(cyberSafeUrl(item.url))}" target="_blank" rel="noreferrer">${escapeHtml(item.label)}</a></li>`).join("")}</ul>` : `<p class="cyber-muted">表示できる資料がありません。</p>`;
  const soExtra = [
    so?.pageUrl ? { label: "総務省：電気通信事故の発生状況（一覧のページ）", url: so.pageUrl } : null,
    so?.excelUrl ? { label: "個々の事故の一覧（Excel）", url: so.excelUrl } : null
  ].filter(Boolean);
  body.innerHTML = `
    <p class="cyber-note">公的機関と通信事業者の公式発表を整理した画面です。<strong>通信などの障害とサイバー攻撃は別</strong>で、原因はここでは判断せず、各機関の発表のとおりに出します。印西市の地図に置ける位置の発表は、いまはありません（全国・事業者単位の発表のため）。CBI（市民団体）の試作で、公式情報ではありません。</p>
    ${failBanner}
    ${carrierPanelHtml(data)}
    <h3>🔐 サイバー：JPCERT/CC の注意喚起</h3>
    ${cyberStatusLine(jp)}
    ${jpHtml}
    <p class="cyber-src">出典：JPCERT/CC（見出しと日付だけを掲載。内容は各リンク先）</p>
    <h3>📡 通信：総務省の電気通信事故の報道資料</h3>
    ${cyberStatusLine(so)}
    <p class="cyber-muted">重大な事故（影響3万人以上かつ2時間以上）などを年度ごとにまとめた資料です。<strong>速報ではありません</strong>。</p>
    ${soHtml}
    <h4>直近の事故（総務省の一覧から、発生が新しい${Array.isArray(so?.incidents?.items) ? so.incidents.items.length : 0}件${so?.incidents?.total ? `／全${Number(so.incidents.total)}件` : ""}）</h4>
    ${cyberIncidentsHtml(so)}
    <p class="cyber-muted">発生要因などの分類は総務省の一覧のとおりです。この分類だけでは、サイバー攻撃かどうかは分かりません。詳しくは各資料で確認してください。</p>
    ${soExtra.length ? cyberLinkList(soExtra) : ""}
    <p class="cyber-src">出典：総務省ホームページ「電気通信事故の発生状況」（題名・公表日・一覧の項目を CBI が整理・長い文は短く切って掲載）</p>
    <h3>📶 ドコモの重要なお知らせ（通信障害等）</h3>
    ${cyberStatusLine(dc)}
    ${cyberFeedListHtml(dc?.items, "表示できるお知らせがありません。")}
    <p class="cyber-src">出典：NTTドコモ「重要なお知らせ（通信障害等）」のRSS（見出しと日付だけを掲載。内容は各リンク先）</p>
    <h3>📶 ほかの通信各社（公式ページ）</h3>
    ${cyberLinkList(CYBER_LINKS.carriers)}
    <h3>🏦 金融庁の新着から（障害・サイバー・不正に関する見出し）</h3>
    ${cyberStatusLine(fsa)}
    ${cyberFeedListHtml(fsa?.items, `直近の新着${Number(fsa?.scanned) || 0}件のうち、該当する見出しはありません。`, true)}
    <p class="cyber-muted">金融庁の新着の見出しに「障害」「サイバー」「不正」などの語を含むものを自動で拾い、半年分を残しています。語で拾うため、拾い漏れがあります。</p>
    <p class="cyber-src">出典：金融庁ウェブサイト（https://www.fsa.go.jp/）。見出し・日付・リンクを CBI が抜き出して掲載（加工）</p>
    <h3>🏦 金融（公式ページへのリンク）</h3>
    ${cyberLinkList(CYBER_LINKS.finance)}
    <p class="cyber-muted">銀行・証券・決済サービスの個別の障害は、各社のお知らせで確認してください。</p>
    <h3>🛰 サイバーの観測・公的機関（リンク）</h3>
    ${cyberLinkList(CYBER_LINKS.cyber)}
    <p class="cyber-muted">リンク先は取得・転載していません。最新の内容は各ページで確認してください。</p>`;
}

async function loadCyberPanel() {
  if (cyberLoading) return;
  if (Date.now() - cyberLoadedAt < 60000 && document.querySelector("#cyber-body .cyber-note")) return;   // 切り替えの連打で何度も読まない
  cyberLoading = true;
  try {
    const res = await fetch(`cyber-status.json?_=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    renderCyberPanel(await res.json(), "");
    cyberLoadedAt = Date.now();
  } catch (error) {
    console.error("通信・金融・サイバーの発表の読み込みに失敗:", error);
    renderCyberPanel(null, error?.message || "接続エラー");
  } finally {
    cyberLoading = false;
  }
}

function writeViewUrl(name, replace) {
  try {
    const url = new URL(window.location.href);
    if (name) url.searchParams.set("mode", name); else url.searchParams.delete("mode");
    history[replace ? "replaceState" : "pushState"]({ mode: name || null }, "", url);
  } catch { /* URL を書き換えられなくても画面は切り替わる */ }
}

// 地図の高さ＝画面の高さ − 上の帯。スマホの用途別の画面で使う（styles.css の body.view-focus）
// 雨量の帯（冠水）と気温の帯（凍結道路）も地図の上に並ぶので数える（数えていなかったため、帯の分だけ地図の下端が画面の外に出ていた・2026-12-23）
// ⚠ 一覧は関数の中に置く（外の const にすると、この行より前に呼ばれたとき読めずに止まる）
function viewChromeNodes() {
  return [document.getElementById("carrier-alert-app"), document.querySelector(".topbar"), ...["preset-bar", "status-strip", "ice-weather-bar", "rain-now-bar"].map(id => document.getElementById(id))];
}
function syncViewChrome() {
  let used = 0;
  viewChromeNodes().forEach(node => {
    if (node && node.offsetParent !== null) used += node.offsetHeight;
  });
  document.documentElement.style.setProperty("--view-chrome-h", `${used}px`);
}

function setView(name, opts = {}) {
  const view = VIEWS[name];
  if (!view) return;
  currentView = name;
  document.body.dataset.view = name;
  document.body.classList.toggle("view-focus", name !== "all");
  // 層：その用途の組み合わせへ入れ替える（change を起こすため click。applyPreset("reset") と同じ作法）
  applyPresetKinds({ passed: true, blocked: true });   // 通れない/通れたのしぼり込みは用途を選び直すたびに両方へ
  const wanted = new Set(view.layers);
  document.querySelectorAll("[data-overlay]").forEach(box => {
    if (box.checked !== wanted.has(box.dataset.overlay)) box.click();
  });
  // この用途で出すボタン・凡例・枠（data-views）。hidden 属性は他の処理が使うので、専用の class で隠す
  document.querySelectorAll("[data-views]").forEach(node => {
    node.classList.toggle("view-off", !node.dataset.views.split(/\s+/).includes(name));
  });
  if (typeof view.onShow === "function") view.onShow();   // 用途に入るたびに呼ぶ（地図の位置は動かさない。onEnter は動かす）
  // 凡例の「›」（続きへ送る）の出し入れを測り直す。凡例の大きさは変わらず中身の幅だけ変わるので、自動では測り直されない
  document.getElementById("map-legend")?.dispatchEvent(new Event("scroll"));
  resetRightAccordion();
  document.querySelectorAll(".preset-btn").forEach(button => button.classList.remove("is-current"));
  syncTogglePresets();
  syncMapLegend();
  const badge = document.getElementById("view-badge");
  if (badge) { badge.textContent = view.label; badge.hidden = false; }
  if (opts.push !== false) writeViewUrl(name, false);
  window.scrollTo(0, 0);
  document.querySelector(".preset-items")?.scrollTo?.({ left: 0 });
  syncViewChrome();
  scheduleMapResize();
  const keep = lastMapView;
  lastMapView = null;
  if (typeof view.onEnter === "function") {
    view.onEnter();
  } else if (keep && keep.moved && keep.view !== "quake") {
    // 2026-10-25 外部レビュー：用途を切り替えただけで場所と縮尺を失わない。地図を動かしていた場合は、そのままの中心・縮尺へ戻す
    // （印西市全域へ戻すのは、地図を動かしていない初回と、地震から出るときだけ）
    setTimeout(() => { map.invalidateSize({ animate: false, pan: false }); map.setView(keep.center, keep.zoom, { animate: false }); userMovedMap = true; }, 320);
  } else {
    // 枠の大きさが変わるので、市全域へ合わせ直す
    setTimeout(() => { userMovedMap = false; inzaiFitDone = false; fitToInzai(true); }, 320);
  }
}

var lastMapView = null;   // 入口へ戻る直前の地図の位置（用途を選び直したとき、場所を保つため）

function showViewGate(opts = {}) {
  if (currentView) lastMapView = { center: map.getCenter(), zoom: map.getZoom(), moved: Boolean(userMovedMap), view: currentView };
  document.body.dataset.view = "gate";
  document.body.classList.remove("view-focus");
  const badge = document.getElementById("view-badge");
  if (badge) badge.hidden = true;
  if (opts.push !== false) writeViewUrl(null, false);
  window.scrollTo(0, 0);
  document.querySelector("#view-gate .view-tile")?.focus({ preventScroll: true });
}

(function initViewGate() {
  // 入口のタイルは本物のリンク（?mode=…）。読み込み直さずその場で切り替える。別タブで開く操作（Ctrl・中クリックなど）は普通のリンクのまま
  document.getElementById("view-gate")?.addEventListener("click", event => {
    const tile = event.target.closest("a.view-tile[data-view]");
    if (tile) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) return;
      event.preventDefault();
      setView(tile.dataset.view);
      return;
    }
    const proxy = event.target.closest("[data-gate-click]");
    if (proxy) document.getElementById(proxy.dataset.gateClick)?.click();
  });
  document.getElementById("view-switch-button")?.addEventListener("click", () => showViewGate());
  // 戻るボタン：用途の画面 → 入口 へ戻れるようにする（スマホの戻るで、いきなりサイトを出てしまわないため）
  window.addEventListener("popstate", () => {
    const mode = new URLSearchParams(window.location.search).get("mode");
    if (VIEWS[mode]) setView(mode, { push: false }); else showViewGate({ push: false });
  });
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(syncViewChrome);
    viewChromeNodes().forEach(node => node && observer.observe(node));
  }
  window.addEventListener("resize", syncViewChrome);
  // index.html の先頭のスクリプトが決めた用途（?mode= や従来の埋め込み・運営・位置指定のURL）。無ければ入口
  const initial = document.body.dataset.view;
  if (VIEWS[initial]) setView(initial, { push: false }); else showViewGate({ push: false });
})();

// ─────────────────────────────────────────────────────────────
// 状況の帯（2026-10-25 外部レビューの指摘1・2）
// どの用途でも、地図の上（と入口）に「警報・注意報／避難情報／避難所／通行止め」の状況を1行で出す。
//  - 取得し直しはしない。気象庁の警報・市の避難情報・避難所・通行止めの、すでに取っている結果を再利用する
//  - ⚠ 取れていないときは「取得できません」と必ず出す。以前は避難情報APIが502のとき何も出ず、「避難情報なし」に見えた
//  - 「発令なし」は、取得に成功したときだけ言う
// ─────────────────────────────────────────────────────────────
var evacFetchState = { ok: null, at: 0, lastOkAt: 0 };
var weatherWarnState = { ok: null, active: [], report: "", at: 0 };
const OFFICIAL_CITY_PORTAL_URL = "https://www.city.inzai.lg.jp/bousaiportal/";
const OFFICIAL_JMA_WARNING_URL = "https://www.jma.go.jp/bosai/warning/#area_type=class20s&area_code=1223100";

function statusHhmm(ms) {
  return ms ? new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }).format(new Date(ms)) : "";
}

function statusChips() {
  const chips = [];
  // ① 警報・注意報（気象庁）
  const w = weatherWarnState;
  if (w.ok === null) {
    chips.push({ cls: "muted", icon: "⚠", text: "警報・注意報：確認中…" });
  } else if (!w.ok) {
    chips.push({ cls: "danger", icon: "⚠", text: "警報・注意報を取得できません。気象庁で確認", title: "「発表なし」ではありません。気象庁のページで確認してください。", href: OFFICIAL_JMA_WARNING_URL });
  } else if (!w.active.length) {
    chips.push({ cls: "ok", icon: "⚠", text: `警報・注意報なし（${statusHhmm(w.at)}確認）`, href: OFFICIAL_JMA_WARNING_URL });
  } else {
    const top = Math.max(...w.active.map(item => item.level));
    const cls = top >= 50 ? "emergency" : top >= 40 ? "danger" : top >= 30 ? "warning" : "advisory";
    const label = top >= 50 ? "特別警報" : top >= 40 ? "危険警報" : top >= 30 ? "警報" : "注意報";
    const names = Array.from(new Set(w.active.map(item => String(item.name).replace(/^レベル\d/, ""))));
    chips.push({ cls, icon: "⚠", text: `${label}：${names.slice(0, 3).join("・")}${names.length > 3 ? ` ほか${names.length - 3}件` : ""}`, href: OFFICIAL_JMA_WARNING_URL });
  }
  // ② 市の避難情報
  const e = evacFetchState;
  const evacs = visibleEvacAlerts();
  if (e.ok === null) {
    chips.push({ cls: "muted", icon: "📢", text: "避難情報：確認中…" });
  } else if (!e.ok) {
    const prev = e.lastOkAt ? `前回 ${statusHhmm(e.lastOkAt)} の内容を地図に表示中。` : "";
    chips.push({ cls: "danger", icon: "📢", text: "避難情報を取得できません。市の公式発表で確認", title: `${prev}「発令なし」ではありません。印西市の公式発表（防災ポータル）で確認してください。`, href: OFFICIAL_CITY_PORTAL_URL });
  } else if (evacs.length) {
    const top = evacs.reduce((a, b) => (b.level > a.level ? b : a));
    chips.push({ cls: top.level >= 4 ? "danger" : "warning", icon: "📢", text: evacAlertSummary(evacs), act: "evac" });
  } else {
    chips.push({ cls: "ok", icon: "📢", text: `避難情報の発令なし（${statusHhmm(e.at)}確認）`, href: OFFICIAL_CITY_PORTAL_URL });
  }
  // ③ 避難所
  if (shelterPayload && shelterPayload.fallback) {
    chips.push({ cls: "caution", icon: "🏫", text: "避難所：開設状況は取得できません（場所だけ表示）", act: "view:shelter" });
  } else if (shelterPayload) {
    const open = officialShelters.filter(shelter => effectiveShelterOpening(shelter).status === "open").length;
    chips.push({ cls: open ? "warning" : "ok", icon: "🏫", text: open ? `避難所：開設中 ${open}か所` : "避難所：開設中の発表なし", act: "view:shelter" });
  } else if (document.getElementById("shelter-summary")?.classList.contains("is-error")) {
    chips.push({ cls: "danger", icon: "🏫", text: "避難所の情報を取得できません。市の公式発表で確認", href: OFFICIAL_CITY_PORTAL_URL });
  } else {
    chips.push({ cls: "muted", icon: "🏫", text: "避難所：確認中…" });
  }
  // ④ 通行止め（読み込み済みのときだけ。ここのために追加の取得はしない）
  if (roadClosuresData && Array.isArray(roadClosuresData.active)) {
    const n = roadClosuresData.active.length;
    chips.push({ cls: n ? "caution" : "ok", icon: "🚧", text: n ? `通行止め ${n}件` : "通行止めの発表なし", act: "view:road" });
  }
  chips.push({ cls: "link", icon: "📄", text: "公式情報", act: "official" });
  // 取れていない・危険なものを先頭へ（スマホは横に流れるので、読まれるのは左端から）。同じ重さの中では元の並び
  const rank = { emergency: 0, danger: 1, warning: 2, advisory: 3, caution: 4, ok: 5, muted: 6, link: 7 };
  return chips.sort((a, b) => rank[a.cls] - rank[b.cls]);
}

function statusChipHtml(chip) {
  const attr = chip.href ? ` data-status-href="${escapeAttribute(chip.href)}"` : chip.act ? ` data-status-act="${escapeAttribute(chip.act)}"` : "";
  const title = chip.title ? ` title="${escapeAttribute(chip.title)}"` : "";
  return `<button type="button" class="status-chip is-${chip.cls}"${attr}${title}><span aria-hidden="true">${chip.icon}</span> ${escapeHtml(chip.text)}</button>`;
}

function renderStatusStrip() {
  try {
    const html = statusChips().map(statusChipHtml).join("");
    ["status-strip", "gate-status-body"].forEach(id => {
      const node = document.getElementById(id);
      if (node) node.innerHTML = html;
    });
  } catch { /* 画面の準備前。準備ができたあとの更新で出る */ }
}

document.addEventListener("click", event => {
  const chip = event.target.closest?.(".status-chip[data-status-href], .status-chip[data-status-act]");
  if (!chip) return;
  if (chip.dataset.statusHref) { window.open(chip.dataset.statusHref, "_blank", "noopener"); return; }
  const act = chip.dataset.statusAct;
  if (act === "official") {
    document.getElementById("official-links-button")?.click();
  } else if (act === "evac") {
    if (document.body.dataset.view === "gate") setView("all");
    mapAlertDismissed = "";
    mapAlertExpanded = true;
    renderMapAlert();
  } else if (act && act.startsWith("view:")) {
    setView(act.slice(5));
  }
});
renderStatusStrip();
setInterval(renderStatusStrip, 60 * 1000);   // 「確認から○分」の時刻は変わらないが、取得の状態が変わったときの取りこぼしを防ぐ
initCarrierAlert();   // 携帯会社の通信障害の帯（どの用途でも）

// ─────────────────────────────────────────────────────────────
// 現在地ボタン（2026-10-25 外部レビューの指摘4）
// 閲覧者向けの常設ボタン。位置は端末の中だけで使い、送らない。許可が得られないときは地名検索へ案内する。
// （道路の記録の「現在地」とは別。記録は従来どおり GPS ボタンから）
// ─────────────────────────────────────────────────────────────
var locateLayer = null;

function locateMe() {
  const status = document.getElementById("map-status");
  const say = text => {
    if (!status) return;
    status.textContent = text;
    setTimeout(() => { if (status.textContent === text) status.textContent = "公開レイヤー接続済み"; }, 9000);
  };
  const openPlaceSearch = () => {
    const panel = document.getElementById("place-panel");
    if (panel && panel.hidden) document.getElementById("legend-place")?.click();
  };
  if (!navigator.geolocation) {
    say("この端末では現在地を取得できません。「場所をさがす」で地名を入れてください。");
    openPlaceSearch();
    return;
  }
  say("現在地を取得しています…");
  navigator.geolocation.getCurrentPosition(position => {
    const latlng = L.latLng(position.coords.latitude, position.coords.longitude);
    const accuracy = Math.round(position.coords.accuracy || 0);
    if (!locateLayer) locateLayer = L.layerGroup().addTo(map);
    locateLayer.clearLayers();
    L.circle(latlng, { radius: Math.min(accuracy, 2000), color: "#1565c0", weight: 1, fillOpacity: 0.12, interactive: false }).addTo(locateLayer);
    L.circleMarker(latlng, { radius: 8, color: "#ffffff", weight: 3, fillColor: "#1565c0", fillOpacity: 1 })
      .bindPopup(`現在地（誤差 約${accuracy}m）`).addTo(locateLayer);
    userMovedMap = true;
    map.setView(latlng, Math.max(map.getZoom(), 15));
    say(`現在地へ移動しました（誤差 約${accuracy}m）。位置は端末の中だけで使い、送りません。`);
  }, error => {
    say(error && error.code === 1
      ? "位置情報が許可されていません。ブラウザの設定で許可するか、「場所をさがす」で地名を入れてください。"
      : "現在地を取得できませんでした。「場所をさがす」で地名を入れてください。");
    openPlaceSearch();
  }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
}

(function initLocateControl() {
  const Locate = L.Control.extend({
    options: { position: "topleft" },
    onAdd() {
      const box = L.DomUtil.create("div", "leaflet-bar locate-control");
      const button = L.DomUtil.create("button", "locate-btn", box);
      button.type = "button";
      button.id = "locate-button";
      button.innerHTML = '<span aria-hidden="true">📍</span><span class="locate-label">現在地</span>';
      button.title = "いまいる場所へ移動します（位置は端末の中だけで使い、送りません）";
      button.setAttribute("aria-label", "現在地");
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.on(button, "click", locateMe);
      return box;
    }
  });
  new Locate().addTo(map);
})();

// 📴 オフラインでも開けるように（2026-11-26・sw.js）。一度開いた端末なら、通信できないときも最後に読み込んだ内容で開く。
// 最初の読み込みは SW がまだ働いていないので、読み込み終わったあとに使った部品・データの URL を SW へ渡して控えさせる。
// 通信が切れている間は、画面の上に「最後に読み込んだ内容です」と出す（古い内容を新しいと思わせない）。
(function initOffline() {
  const params = new URLSearchParams(location.search);
  const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (!("serviceWorker" in navigator) || (location.protocol !== "https:" && !local) || params.has("nosw")) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").then(() => navigator.serviceWorker.ready).then(reg => {
      const urls = performance.getEntriesByType("resource").map(entry => entry.name)
        .filter(url => /^https:\/\/(cdn\.jsdelivr\.net|cidao\.vercel\.app\/api\/disaster\/)/.test(url) || url.startsWith(location.origin));
      reg.active?.postMessage({ type: "warm", urls: [location.href.split("#")[0], ...urls] });
    }).catch(() => {});
  });
  const note = document.createElement("div");
  note.className = "offline-note";
  note.setAttribute("role", "status");
  note.hidden = true;
  note.textContent = "📴 通信できません。最後に読み込んだ内容を表示しています（時刻は各欄の「◯時点」を見てください）";
  document.body.appendChild(note);
  const sync = () => { note.hidden = navigator.onLine; };
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  sync();
})();
