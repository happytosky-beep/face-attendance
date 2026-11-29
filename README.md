# 얼굴인식 출퇴근 · 생산성 (MVP)

이동형 생산기지용 얼굴인식 출퇴근 앱입니다. 앱 주소: https://happytosky-beep.github.io/face-attendance/

- 얼굴인식은 기기 안에서 처리합니다 (face-api.js). 사진은 저장하지 않습니다.
- GPS로 가장 가까운 기지를 자동으로 판별합니다.
- 출퇴근 기록은 Google Sheet에 계속 쌓입니다. 통신이 끊기면 기기에 보관했다가 다시 연결되면 보냅니다.
- 생산성 = 생산량(Output 시트) ÷ 근무시간(첫 인식부터 마지막 인식까지)

## 서버(Google Sheet) 설치

1. 새 Google 스프레드시트를 만들고 **확장 프로그램 → Apps Script**를 엽니다.
2. [`apps-script/Code.gs`](apps-script/Code.gs) 내용을 전부 붙여 넣고 저장합니다.
3. 함수 목록에서 `setup`을 선택해 **실행**하고 권한을 승인합니다.
   - 시트 6개(Sites, JobTypes, Output, Workers, Events, Daily)가 만들어집니다.
   - **실행 로그**에 나오는 API 키를 메모합니다.
4. **배포 → 새 배포 → 웹 앱**을 선택하고, 실행 사용자는 **나**, 액세스 권한은 **모든 사용자**로 설정한 뒤 배포합니다. 나오는 URL을 복사합니다.
5. 앱의 **설정** 탭에 URL과 API 키를 넣고 **[연결 테스트 · 동기화]**를 누릅니다.

## 시트에 직접 넣는 데이터 (Palantir 연결 전까지)

| 시트 | 내용 | 비고 |
|---|---|---|
| Sites | siteId, name, lat, lng, radiusM, active | 기지 좌표와 반경(m). 추후 Palantir에서 가져옴 |
| JobTypes | code, name | 직종 목록. 추후 Palantir 코드 테이블 |
| Output | date(YYYY-MM-DD), siteId, workerId, quantity, unit, note | 생산실적. workerId는 Workers 시트에서 확인 |

Workers와 Events 시트는 앱이 기록합니다. Events는 수정하거나 삭제하지 마세요.

## 주의

얼굴 특징값은 생체정보(민감정보)입니다. 작업자별로 서면 동의를 받고, 시트의 공유 범위를 최소로 유지하세요.
