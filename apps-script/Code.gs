/**
 * 얼굴인식 출석체크 — Google Sheet 백엔드 (Palantir 이식 전 임시 저장소)
 *
 * 시트 구성
 *   Sites      기지 목록 (임시: Palantir에서 가져올 데이터)       siteId | name | lat | lng | radiusM | active
 *   JobTypes   직종 목록 (임시: Palantir 코드 테이블)            code | name
 *   Output     생산실적 (임시: Palantir 생산 데이터)              date | siteId | workerId | quantity | unit | note
 *   Workers    등록된 작업자 + 얼굴 특징값                       (앱이 기록)
 *   Events     출퇴근 이벤트 — 계속 누적, 수정·삭제하지 않음      (앱이 기록)
 *   Daily      일별 근무시간·생산성 (리포트 요청 시 재계산)
 *
 * 설치
 *   1) 새 Google 스프레드시트 → 확장 프로그램 → Apps Script → 이 코드 붙여넣기
 *   2) 함수 목록에서 setup 실행 (권한 승인) → 시트와 API 키가 만들어짐 (실행 로그에서 키 확인)
 *   3) 배포 → 새 배포 → 웹 앱 / 실행: 나 / 액세스: 모든 사용자 → URL을 앱 설정에 입력
 *   코드 수정 후에는 배포 관리 → 수정 → 새 버전
 */

const SHEETS = {
  Sites:    ['siteId', 'name', 'lat', 'lng', 'radiusM', 'active'],
  JobTypes: ['code', 'name'],
  Output:   ['date', 'siteId', 'workerId', 'quantity', 'unit', 'note'],
  Workers:  ['workerId', 'name', 'empNo', 'jobCode', 'jobName', 'descriptors', 'createdAt', 'device', 'active'],
  Events:   ['eventId', 'ts', 'date', 'time', 'workerId', 'name', 'jobCode', 'type', 'siteId', 'siteName',
             'lat', 'lng', 'accuracyM', 'siteDistM', 'similarity', 'device', 'receivedAt'],
  Daily:    ['date', 'workerId', 'name', 'jobName', 'siteName', 'firstIn', 'lastOut', 'hours',
             'output', 'unit', 'perHour'],
};
const TZ = 'Asia/Seoul';

/* ---------- 최초 1회 실행 ---------- */
function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(SHEETS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.appendRow(SHEETS[name]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, SHEETS[name].length).setFontWeight('bold');
    }
  });
  // 예시 데이터 (Palantir 연결 전까지 직접 관리)
  const sites = ss.getSheetByName('Sites');
  if (sites.getLastRow() === 1) sites.appendRow(['S001', '예시 이동형 기지 A', 37.5665, 126.9780, 500, true]);
  const jobs = ss.getSheetByName('JobTypes');
  if (jobs.getLastRow() === 1) [['J01', '용접'], ['J02', '배관'], ['J03', '전기'], ['J04', '조립'], ['J05', '검수']]
    .forEach(r => jobs.appendRow(r));
  ss.getSheetByName('Workers').getRange('F:F').setWrap(false);
  ['Events', 'Daily'].forEach(n => ss.getSheetByName(n).getRange('A:Z').setNumberFormat('@')); // 텍스트 그대로 저장

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_KEY')) props.setProperty('API_KEY', Utilities.getUuid().slice(0, 8));
  if (!props.getProperty('ADMIN_PIN')) props.setProperty('ADMIN_PIN', String(Math.floor(100000 + Math.random() * 900000)));
  const sheet1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet1);
  Logger.log('설치 완료. 앱 설정에 넣을 API 키: ' + props.getProperty('API_KEY'));
  Logger.log('기지 관리용 관리자 PIN: ' + props.getProperty('ADMIN_PIN'));
}

/* ---------- HTTP ---------- */
function doGet(e) { return handle_(e.parameter || {}); }
function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents || '{}'); } catch (err) { return json_({ ok: false, error: '잘못된 요청 형식' }); }
  return handle_(body);
}

function handle_(p) {
  try {
    const key = PropertiesService.getScriptProperties().getProperty('API_KEY');
    if (!key || p.key !== key) return json_({ ok: false, error: 'API 키가 올바르지 않습니다' });
    switch (p.action) {
      case 'bootstrap':      return json_(Object.assign({ ok: true }, bootstrap_()));
      case 'registerWorker': return json_(registerWorker_(p.worker));
      case 'deactivateWorker': return json_(deactivateWorker_(p.workerId));
      case 'logEvents':      return json_(logEvents_(p.events || []));
      case 'report':         return json_(report_(p.from, p.to));
      case 'saveSite':       return json_(saveSite_(p));
      case 'deactivateSite': return json_(deactivateSite_(p));
      default:               return json_({ ok: false, error: '알 수 없는 action: ' + p.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- 공통 ---------- */
function sheet_(name) { return SpreadsheetApp.getActive().getSheetByName(name); }
function rows_(name) {
  const sh = sheet_(name); const last = sh.getLastRow();
  if (last < 2) return [];
  const head = SHEETS[name];
  return sh.getRange(2, 1, last - 1, head.length).getValues().map(r => {
    const o = {}; head.forEach((h, i) => o[h] = r[i]); return o;
  });
}
function isActive_(v) { return v === '' || v === true || String(v).toUpperCase() === 'TRUE' || v === 1; }
function str_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v); }

/* ---------- 액션 ---------- */
function bootstrap_() {
  return {
    sites: rows_('Sites').filter(s => s.siteId && isActive_(s.active))
      .map(s => ({ siteId: String(s.siteId), name: String(s.name), lat: Number(s.lat), lng: Number(s.lng), radiusM: Number(s.radiusM) || 500 })),
    jobTypes: rows_('JobTypes').filter(j => j.code).map(j => ({ code: String(j.code), name: String(j.name) })),
    workers: rows_('Workers').filter(w => w.workerId && isActive_(w.active)).map(w => ({
      workerId: String(w.workerId), name: String(w.name), empNo: String(w.empNo), jobCode: String(w.jobCode),
      jobName: String(w.jobName), descriptors: JSON.parse(w.descriptors || '[]'),
    })),
    serverTime: new Date().toISOString(),
  };
}

function registerWorker_(w) {
  if (!w || !w.workerId || !w.name || !w.jobCode || !Array.isArray(w.descriptors) || !w.descriptors.length)
    return { ok: false, error: '이름·직종·얼굴 데이터가 필요합니다' };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_('Workers');
    const found = sh.getRange('A:A').createTextFinder(String(w.workerId)).matchEntireCell(true).findNext();
    if (found) return { ok: true, duplicate: true };
    sh.appendRow([w.workerId, w.name, w.empNo || '', w.jobCode, w.jobName || '', JSON.stringify(w.descriptors),
      w.createdAt || new Date().toISOString(), w.device || '', true]);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

function deactivateWorker_(id) {
  const sh = sheet_('Workers');
  const found = sh.getRange('A:A').createTextFinder(String(id)).matchEntireCell(true).findNext();
  if (!found) return { ok: false, error: '작업자를 찾을 수 없습니다' };
  sh.getRange(found.getRow(), SHEETS.Workers.indexOf('active') + 1).setValue(false);
  sh.getRange(found.getRow(), SHEETS.Workers.indexOf('descriptors') + 1).setValue('[]'); // 얼굴 데이터 파기
  return { ok: true };
}

/* ---------- 기지 관리 (관리자 PIN 필요) ---------- */
function checkAdmin_(p) {
  const pin = PropertiesService.getScriptProperties().getProperty('ADMIN_PIN');
  if (!pin) throw new Error('관리자 PIN이 없습니다. Apps Script에서 setup을 다시 실행하세요');
  if (String(p.pin || '') !== pin) throw new Error('관리자 PIN이 올바르지 않습니다');
}
function saveSite_(p) {
  checkAdmin_(p);
  const s = p.site || {};
  const name = String(s.name || '').trim(), lat = Number(s.lat), lng = Number(s.lng), r = Math.round(Number(s.radiusM) || 500);
  if (!name) return { ok: false, error: '기지 이름이 필요합니다' };
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) || (lat === 0 && lng === 0)) return { ok: false, error: '좌표가 올바르지 않습니다' };
  if (r < 20 || r > 20000) return { ok: false, error: '반경은 20~20000m 사이여야 합니다' };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_('Sites');
    let row = 0;
    if (s.siteId) {
      const f = sh.getRange('A:A').createTextFinder(String(s.siteId)).matchEntireCell(true).findNext();
      if (f) row = f.getRow();
    }
    const id = row ? String(s.siteId) : 'S' + Utilities.formatDate(new Date(), TZ, 'yyMMddHHmmss');
    const values = [[id, name, lat, lng, r, true]];
    if (row) sh.getRange(row, 1, 1, 6).setValues(values);
    else sh.getRange(sh.getLastRow() + 1, 1, 1, 6).setValues(values);
    return { ok: true, siteId: id, updated: !!row };
  } finally { lock.releaseLock(); }
}
function deactivateSite_(p) {
  checkAdmin_(p);
  const sh = sheet_('Sites');
  const f = sh.getRange('A:A').createTextFinder(String(p.siteId || '')).matchEntireCell(true).findNext();
  if (!f || f.getRow() === 1) return { ok: false, error: '기지를 찾을 수 없습니다' };
  sh.getRange(f.getRow(), SHEETS.Sites.indexOf('active') + 1).setValue(false);
  return { ok: true };
}

// 같은 eventId는 한 번만 저장 → 앱이 재전송해도 중복되지 않음
function logEvents_(events) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_('Events');
    const last = sh.getLastRow();
    const existing = new Set(last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0])) : []);
    const now = new Date().toISOString();
    const rows = [], accepted = [];
    events.forEach(ev => {
      if (!ev || !ev.eventId) return;
      accepted.push(ev.eventId);
      if (existing.has(String(ev.eventId))) return;
      existing.add(String(ev.eventId));
      rows.push(SHEETS.Events.map(h => h === 'receivedAt' ? now : (ev[h] == null ? '' : ev[h])));
    });
    if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, SHEETS.Events.length).setValues(rows);
    return { ok: true, accepted: accepted, inserted: rows.length };
  } finally { lock.releaseLock(); }
}

/* 일별 근무시간 = 그날 첫 인식 ~ 마지막 인식 (기기와 무관하게 계산)
   생산성 = Output 시트의 생산량 합계 ÷ 근무시간 */
function report_(from, to) {
  from = from || '0000-00-00'; to = to || '9999-99-99';
  const workers = {}; rows_('Workers').forEach(w => workers[String(w.workerId)] = w);
  const jobs = {}; rows_('JobTypes').forEach(j => jobs[String(j.code)] = String(j.name));
  const byKey = {};
  rows_('Events').forEach(ev => {
    const d = str_(ev.date); if (d < from || d > to) return;
    const k = d + '|' + ev.workerId;
    const t = String(ev.ts);
    const g = byKey[k] || (byKey[k] = { date: d, workerId: String(ev.workerId), name: String(ev.name), jobCode: String(ev.jobCode), first: t, last: t, hasOut: false, sites: {} });
    if (t < g.first) g.first = t;
    if (t > g.last) g.last = t;
    if (ev.siteName) g.sites[String(ev.siteName)] = 1;
    if (String(ev.type) === 'OUT') g.hasOut = true;
  });
  const out = {};
  rows_('Output').forEach(o => {
    const d = str_(o.date); if (d < from || d > to) return;
    const k = d + '|' + o.workerId;
    const g = out[k] || (out[k] = { qty: 0, unit: String(o.unit || '') });
    g.qty += Number(o.quantity) || 0;
  });
  const fmt = iso => Utilities.formatDate(new Date(iso), TZ, 'HH:mm');
  const result = Object.keys(byKey).sort().map(k => {
    const g = byKey[k];
    const hours = Math.round((new Date(g.last) - new Date(g.first)) / 36e5 * 100) / 100;
    const o = out[k];
    const w = workers[g.workerId];
    return {
      date: g.date, workerId: g.workerId, name: g.name,
      jobName: jobs[g.jobCode] || (w && String(w.jobName)) || g.jobCode,
      siteName: Object.keys(g.sites).join(', '),
      firstIn: fmt(g.first), lastOut: (g.hasOut || g.last !== g.first) ? fmt(g.last) : '',
      hours: hours > 0 ? hours : 0,
      output: o ? o.qty : '', unit: o ? o.unit : '',
      perHour: (o && hours > 0) ? Math.round(o.qty / hours * 100) / 100 : '',
    };
  });
  // Daily 시트 갱신 (전체 기간 요청일 때만 덮어씀)
  if (from === '0000-00-00' && to === '9999-99-99') {
    const sh = sheet_('Daily');
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, SHEETS.Daily.length).clearContent();
    if (result.length) sh.getRange(2, 1, result.length, SHEETS.Daily.length).setValues(result.map(r => SHEETS.Daily.map(h => r[h])));
  }
  return { ok: true, rows: result };
}

/* 시트 메뉴: 리포트 수동 갱신 */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('출석체크').addItem('Daily 시트 다시 계산', 'rebuildDaily').addToUi();
}
function rebuildDaily() { report_(); }
