# 집 안에 설치하기

[← MyTV 매니저](../README.md)

**시놀로지 NAS를 처음 설정한다면 [완성된 Docker 이미지로 설치하기](../README.md#시놀로지-nas에-관리-서버-설치하기)를 이용하세요.** NAS에서 Node.js를 설치하거나 저장소를 내려받을 필요가 없습니다. 이 문서 2절은 소스에서 실행하려는 사용자를 위한 별도 경로입니다. 두 서버를 동시에 실행하지 마세요.

TV 앱을 바로 설치하려면 [Developer Mode 켜기](#tv에서-developer-mode-켜기)부터 시작하세요. [릴리스 IPK](https://github.com/toughCSB/my-LG-TV/releases/tag/v0.4.19)를 사용하면 개발 PC에서 Node.js나 webOS CLI를 설치하거나 앱을 빌드하는 과정을 건너뛸 수 있습니다. NAS의 MyTV 서버와 부모폰 등록은 별도로 준비합니다.

이 문서에서는 예시로 NAS를 `192.168.50.10`, 거실 TV를 `192.168.50.20`으로 표기합니다. **본인의 주소로 교체하세요.** 운영 중인 NAS에 이미 MyTV 서버가 있는 경우에는 별도 포트와 데이터 디렉터리를 준비하기 전까지 두 번째 서버를 실행하지 마세요.

## 1. 설치 전 확인

- TV와 NAS에 고정 주소 또는 공유기의 DHCP 예약을 사용합니다. 부모폰은 같은 집 Wi-Fi에 연결합니다. NAS와 TV는 유선이어도 됩니다.
- 부모폰의 사설 IPv4 앞 세 묶음이 NAS와 같아야 합니다. 게스트 네트워크의 단말 격리, 별도 VLAN, 일부 VPN과 사설 DNS는 접속을 방해할 수 있습니다.
- 아래 예시는 Linux 호스트 네트워크를 쓰는 Docker Compose를 기준으로 합니다. Docker Desktop, 다른 NAS OS, 브리지 네트워크에서는 바인딩 주소와 멀티캐스트 경로를 다시 검토하세요.
- 서버의 시각을 맞추세요. 시청 시간과 통계의 날짜 경계는 한국 시각 기준입니다.
- NAS와 TV 간 통신이 끊기면 외부 앱의 강제 종료는 보장되지 않습니다. 처음 검증할 때는 기존 TV 잠금을 유지하고 보호자가 옆에서 시험하세요.

| 연결 | 사용처 |
| --- | --- |
| NAS 내부 `127.0.0.1:4381` | 부모폰 등록 번호 발급, 내부 HTTPS 프록시의 전달 대상 |
| TV → NAS 사설 IP의 TCP `4381` | TV 전용 API, My Video 원본 스트리밍. 서버가 TV의 출발지 주소를 검사합니다. |
| 부모폰 → NAS 사설 IP의 TCP `4382` | 같은 집에서만 쓰는 HTTP 관리 화면. 이 연결은 암호화되지 않습니다. |
| 부모폰 → 내부 HTTPS 주소의 TCP `443` | Chrome에 설치하는 웹앱. 유효한 인증서와 내부 DNS가 필요합니다. |
| NAS → TV TCP `3001` | 페어링, 현재 앱 확인, 앱 종료, 경고, 복귀 등 SSAP 제어 |
| TV → LAN UDP `1900` | SSDP 전원 신호 감지. 수신이 어려우면 재접속이 늦어질 수 있습니다. |

공유기에서 인터넷 방향 포트 포워딩을 설정하지 않습니다. NAS 방화벽에서도 필요한 집 안 기기에만 허용하세요. 부모폰에 연결할 수 있는 로컬 주소와 TV 전용 주소는 용도가 다릅니다.

## 2. NAS에서 관리 서버 준비

**이미지 설치를 마쳤다면 이 절을 건너뜁니다.** 다음 절의 `docker compose exec` 명령은 NAS의 프로젝트 폴더에서 실행합니다. Container Manager의 컨테이너 터미널에서는 `cd /app` 후 `node scripts/parents.js mom`처럼 `node`부터 실행합니다.

새 프로젝트 디렉터리에서 실행합니다. Node.js 22.14 이상으로 의존성을 설치합니다. 다른 컴퓨터에서 만든 `node_modules`는 옮기지 마세요.

```sh
git clone https://github.com/toughCSB/my-LG-TV.git
cd my-LG-TV
npm ci
mkdir -p .local/home deploy/nas/data
cd deploy/nas
cp -n .env.example .env
```

[`.env.example`](../deploy/nas/.env.example)을 참고해 로컬 `.env`를 편집합니다.

| 변수 | 설정 방법 |
| --- | --- |
| `ONAIR_UID`, `ONAIR_GID` | NAS에서 서비스에 사용할 계정의 숫자 UID와 GID입니다. `id`로 확인합니다. 해당 계정에 소스와 미디어 읽기, `deploy/nas/data` 쓰기 권한이 필요합니다. |
| `NAS_LAN_IP`, `TV_LAN_IP` | NAS와 거실 TV의 서로 다른 사설 IPv4입니다. |
| `TV_CONTROL` | 처음에는 `observe`로 둡니다. 모델을 확인한 뒤 지원되는 거실 TV에서만 `SJ8570`으로 변경합니다. |
| `PUBLIC_ORIGIN` | 처음 HTTP로 확인할 때는 비웁니다. HTTPS 사용 시 경로와 마지막 슬래시 없이 `https://mytv.example.org` 형식으로 지정합니다. 실제로 소유하고 집 안에서 해석되는 이름이 필요합니다. |
| `MOVIES_DIR`, `DRAMA_KR_DIR`, `DRAMA_WORLD_DIR`, `VARIETY_DIR` | 실제 존재하는 네 디렉터리의 절대 경로입니다. 영화·국내 드라마·해외 드라마·예능 순서입니다. |

NAS에 Node.js가 없다면 저장소 루트에서 해당 계정으로 아래 명령을 사용해 Linux용 의존성을 설치할 수도 있습니다.

```sh
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/app" -w /app node:22-bookworm-slim npm ci
```

아래부터는 `deploy/nas` 디렉터리를 기준으로 합니다. 기존 서버와 동일한 포트를 점유하는 서비스가 없는지 확인하세요.

```sh
docker compose config --quiet
docker compose up -d
docker compose ps
```

TV에 LG 기기 제어 승인 요청이 표시되면 NAS에서 시작한 연결인지 확인한 뒤 허용합니다. 이 단계에서 제어 대상 모델을 확인합니다. 관찰 모드에서는 앱과 전원 제어가 제한됩니다. NAS의 `data/`에는 기기 키, 시청 상태와 등록 정보가 저장됩니다. 폴더를 보호하고 업데이트 전에 별도로 백업하세요.

## 3. 부모폰 등록과 부모 모드 PIN

부모폰은 각자 갤럭시에서 Chrome을 사용합니다. 설치형 웹앱을 쓸 계획이면 아래 **HTTPS 설정을 먼저** 마치고 처음부터 그 주소로 등록하세요. 브라우저나 접속 주소를 바꾸면 기존 인증 정보가 따라가지 않을 수 있습니다.

1. 같은 집 Wi-Fi에서 부모용 주소를 엽니다. HTTP 예시는 `http://192.168.50.10:4382`입니다.
2. NAS의 개인 터미널에서 원하는 부모 계정에 대해 아래 명령 중 하나를 실행합니다. 일회용 네 자리 번호는 해당 터미널에서만 확인합니다.
3. 휴대폰에서 같은 부모를 선택하고 10분 안에 입력합니다. 다른 부모도 별도로 등록합니다.
4. 앱을 닫았다가 같은 주소에서 다시 열어 자동 로그인을 확인합니다. 같은 부모 이름으로 새로 등록하면 이전 등록은 해제됩니다.

```sh
docker compose exec onair node scripts/parents.js mom
docker compose exec onair node scripts/parents.js dad
```

TV의 무제한 부모 모드를 사용하려면 **부모폰 등록 번호와 별개로** 네 자리 PIN을 처음 한 번 정합니다. 아래 명령은 입력을 숨기며 기존 PIN 파일을 덮어쓰지 않습니다.

```sh
docker compose exec onair node scripts/parents.js init-pin
```

부모 모드에 들어가면 기존 자녀 승인 시간은 회수됩니다. 시청 후 부모 모드를 직접 종료하세요.

### 선택 사항 · Chrome 설치형 웹앱

이 집에서는 AdGuard Home이 전용 이름을 내부 주소로 해석하고, DSM이 HTTPS 요청을 NAS의 관리 서버에 전달합니다. 예제는 DNS나 DSM을 자동 변경하지 않습니다.

- 내부 DNS에서 전용 이름이 NAS의 사설 IP로만 해석되도록 합니다. 해당 이름에 대해 휴대폰이 신뢰할 수 있는 인증서를 준비합니다.
- DSM에서 해당 호스트만 `http://127.0.0.1:4381`로 전달합니다. 접근 가능한 출발지를 집 안으로 제한합니다.
- 외부 요청의 전달 헤더를 그대로 받지 말고 프록시에서 덮어씁니다. `Host`는 등록한 호스트명, `X-Forwarded-Proto`는 `https`, `X-Forwarded-For`는 실제 부모폰 IPv4 한 개여야 합니다. 프록시의 서버 전송 이벤트(SSE) 버퍼링과 유휴 시간 제한도 확인하세요.
- `PUBLIC_ORIGIN`을 해당 주소로 바꾼 뒤 Container Manager에서 YAML 변경을 적용하거나 프로젝트 폴더에서 `docker compose up -d`를 실행합니다. 갤럭시 Chrome에서 그 주소로 접속해 등록하고 브라우저의 설치 메뉴를 사용합니다.
- HTTP 보조 경로는 계속 활성화됩니다. 사용하지 않는 경우 NAS 방화벽에서 접근을 제한합니다. 내부 DNS 주소를 따로 처리하는 [특수 구성](../server/parent-dns.js)은 원래 집에 맞춘 선택 사항이며 위 절차에는 필요하지 않습니다.

## 4. SJ8570에 TV 앱 설치

### TV에서 Developer Mode 켜기

1. TV와 개발 PC를 같은 집 네트워크에 연결합니다. PC에서 [LG webOS TV 개발자 사이트](https://webostv.developer.lge.com/)에 접속해 **SIGN IN**에서 계정을 준비합니다.
2. TV 앱 스토어에서 **Developer Mode**를 검색해 설치합니다. TV에서 앱을 열고 LG 개발자 계정으로 로그인합니다. PC에서 로그인한 뒤에도 TV 앱에서 별도로 로그인해야 합니다.
3. **Dev Mode Status**를 켜면 TV가 재부팅됩니다. Developer Mode 앱을 다시 열고 TV의 IP 주소와 **Remain Session**을 확인합니다.

개발자 모드에는 사용 기한이 있습니다. 만료 전에 TV를 인터넷에 연결하고 **EXTEND**를 눌러 연장하세요. 만료 후 재부팅 등으로 개발자 모드가 해제되면 설치했던 개발용 앱이 삭제됩니다. [LG 공식 문서에서 TV 화면 예시 보기](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app)

### 빌드 없이 IPK 설치하기

1. PC에서 **[SJ8570 거실용 IPK](https://github.com/toughCSB/my-LG-TV/releases/download/v0.4.19/com.private.onair_0.4.19_all.ipk)**를 받습니다. 파일은 압축을 풀지 않고 그대로 사용합니다. [OLED48C2 시험용 IPK](https://github.com/toughCSB/my-LG-TV/releases/download/v0.4.19/com.private.onair.c2_0.4.19_all.ipk)는 [별도 시험 서버](#5-다른-환경에-맞게-수정하기)에만 연결합니다.
2. PC 운영체제에 맞는 [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop/releases/latest)를 설치합니다. 이 프로그램은 webOS TV에 앱을 설치할 수 있는 [오픈 소스 도구](https://github.com/webosbrew/dev-manager-desktop)입니다.
3. TV의 **Developer Mode → Key Server**를 켭니다. PC의 webOS Dev Manager에서 TV 추가를 선택하고 개발자 모드 방식으로 TV의 IP와 화면에 표시된 **Passphrase 6글자**를 입력합니다. 대소문자를 구분합니다.
4. 연결한 모델과 IP를 확인한 뒤 **Apps → Install**에서 내려받은 `.ipk`를 선택합니다. 설치가 끝나면 TV 앱 목록에서 **MyTV 매니저**를 엽니다.
5. SJ8570에서는 아래 명령어 단계를 건너뛰고 **[MyTV 서버와 TV 연결](#mytv-서버와-tv-연결)**로 이동합니다.

다운로드한 파일을 확인하려면 [SHA256SUMS.txt](https://github.com/toughCSB/my-LG-TV/releases/download/v0.4.19/SHA256SUMS.txt)에서 같은 파일명의 값을 찾습니다. Windows PowerShell에서 다운로드 폴더를 열고 아래 명령의 결과와 비교합니다. 48C2 시험판은 파일명에 `.c2`가 포함됩니다.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\com.private.onair_0.4.19_all.ipk
```

### PC에서 빌드하고 TV에 연결하기

소스 코드를 수정하거나 명령줄에서 직접 패키징할 때 사용하는 절차입니다. 위에서 IPK를 설치했다면 이 단계는 필요 없습니다.

개발 PC에서 [저장소](https://github.com/toughCSB/my-LG-TV)를 내려받고 `package.json`이 있는 폴더에서 실행합니다. 프로젝트에 webOS CLI가 포함되어 있어 `npm ci`로 함께 설치됩니다.

```sh
npm ci
npm run build:tv
npx --no-install ares-setup-device
```

대화형 설정에서 **add**를 선택하고 TV를 `living`이라는 별칭으로 추가합니다. 호스트는 TV의 실제 IP 주소, 포트는 `9922`, 사용자 이름은 `prisoner`입니다. SSH 비밀번호 칸은 비워 둡니다.

이제 TV의 Developer Mode 앱에서 **Key Server**를 켭니다. 아래 첫 명령의 `input passphrase` 입력창에 **TV 화면 왼쪽 아래의 Passphrase 6글자**를 대소문자까지 맞춰 입력합니다. 연결이 거절되면 TV에서 Key Server가 여전히 켜져 있는지 확인하세요.

```sh
npx --no-install ares-novacom -d living --getkey
npx --no-install ares-device -d living -i
```

### 명령줄에서 IPK 설치하기

**모델과 주소를 먼저 대조합니다.** 아래 예시는 거실용 0.4.19입니다. 다른 버전에서는 [빌드 스크립트](../scripts/package.js)가 생성한 `dist/onair.json`의 파일명을 확인합니다. 같은 앱 ID가 이미 설치돼 있으면 업데이트됩니다.

```sh
npx --no-install ares-install -d living dist/com.private.onair_0.4.19_all.ipk
npx --no-install ares-install -d living -l
```

### MyTV 서버와 TV 연결

1. TV 앱부터 설치했다면 [NAS 관리 서버와 부모폰 등록](../README.md#시놀로지-nas에-관리-서버-설치하기)을 먼저 마칩니다. 모델이 SJ8570 계열이고 TV의 제어 요청을 허용했다면 Container Manager의 YAML에서 `TV_CONTROL`을 `"SJ8570"`으로 바꾸고 프로젝트에 적용합니다. 소스 설치를 선택했다면 NAS의 `.env`에서 `TV_CONTROL=SJ8570`으로 바꾸고 `docker compose up -d`를 실행합니다. 연결이 새로 요청되면 확인합니다.
2. 부모폰의 **설정 → 기기 연결 → TV 런처 → 번호 발급**에서 일회용 여덟 자리 번호를 받습니다.
3. TV에서 MyTV 매니저를 열고 NAS 주소를 입력합니다. 예시 주소는 `http://192.168.50.10:4381`입니다. 3분 안에 여덟 자리 번호를 입력합니다.
4. 부모폰의 현재 앱이 TV와 일치하는지 확인합니다. 연결 번호가 만료되면 새로 발급합니다. 개발자 모드 유지 시간도 정기적으로 확인하세요.

**LG 연결 허용**, **MyTV의 여덟 자리 연결**, **부모폰의 일회용 등록**, **부모 모드 PIN**은 서로 다른 절차입니다. 개발자 Passphrase는 TV 앱을 설치하는 PC에서만 사용합니다.

## 5. 다른 환경에 맞게 수정하기

- **공유 폴더** · 예제는 NAS의 실제 폴더를 컨테이너 안에서 `/media/21.MOVIE`, `22.한국 드라마`, `23.해외 드라마`, `24.TV`로 연결합니다. 경로가 다르면 우선 호스트 경로만 바꾸세요. 폴더 개수나 내부 이름도 바꾼다면 `MEDIA_FOLDERS`, 마운트 대상과 TV 분류를 함께 맞춥니다. 사용하지 않는 폴더 자리에 NAS 최상위 폴더를 지정하지 마세요.
- **다른 TV** · [모델 검사](../server/tv.js), [실행 앱 ID](../tv/services.cjs), [전경·시간 처리](../server/time.js), [기기 출처 검사](../server/app.js)를 확인합니다. 실제 모델의 앱 목록과 동작이 다를 수 있습니다. 새 모델은 관찰 모드와 모의 시험에서 시작하고 앱 전환, 시간 만료, HDMI 보호를 개별 확인하세요.
- **48C2 시험판** · `npm run build:c2`는 `com.private.onair.c2`를 별도로 빌드합니다. 별도 서버와 데이터 디렉터리를 준비하고 `TV_CONTROL=C2_TEST`를 사용합니다. 거실 서버와 포트가 충돌하지 않도록 격리하세요. 기본 거실용 Compose는 SJ8570용입니다.
- **날씨** · Open-Meteo에 강남구청의 고정 좌표로 예보를 요청합니다. NAS의 영상명이나 부모폰 위치를 날씨 요청에 넣지 않습니다. 지역을 바꾸면 예보 좌표, TV 지역명과 시각 계산을 함께 수정하세요.

### Plex 포스터 연결

거실 SJ8570은 **TV 앱 0.4.19와 해당 버전의 NAS 서버를 함께** 사용합니다. 48C2 시험판도 같은 방식으로 조회합니다. Plex는 선택 사항이며, 데모와 관찰 모드에서는 실제 Plex 정보를 요청하지 않습니다.

1. **서버 위치** — [Plex 연동 코드](../server/plex.js)는 MyTV와 같은 NAS에서 실행되는 Plex Media Server에 `127.0.0.1:32400`으로 접속합니다. 예제 Compose는 호스트 네트워크를 사용합니다.
2. **파일 경로** — Plex가 보고하는 파일 경로와 MyTV의 상대 경로가 일치해야 합니다. 예를 들어 Plex의 `/volume3/21.MOVIE/New Movie/작품.mkv`와 MyTV의 `/media/21.MOVIE/New Movie/작품.mkv`는 같은 작품입니다. 다른 경로를 쓰면 [`localPath`와 `allowed`](../server/plex.js)를 환경에 맞추세요. Compose의 호스트 경로만 바꿔도 Plex가 보고하는 경로는 그대로입니다.
3. **토큰 보관** — NAS에서 필요한 라이브러리만 볼 수 있는 Plex 계정의 토큰을 준비합니다. 이미지 설치는 `docker-compose.yml` 옆에, 소스 설치는 저장소 루트의 `package.json` 옆에 `.mytv-plex` 일반 파일을 만듭니다. 서버 실행 계정이 소유하도록 하고 권한을 `0600`으로 설정한 뒤 토큰 한 줄을 저장합니다. 이미지 설치에서는 YAML의 `./.mytv-plex:/app/.mytv-plex:ro` 줄 앞의 `#`도 지우고 적용합니다. 토큰을 TV, 명령행 인자, 이슈, 커밋이나 배포 파일에 넣지 마세요.
4. **TV에서 확인** — 시청을 승인하고 **My Video → 영화 → 최신영화**에서 포스터를 선택합니다. **1**로 보기 전환, **2**로 정렬, **0**으로 상세 정보를 확인합니다. NAS는 이미지 요청 전후에 시청 승인과 TV의 현재 앱을 확인합니다.

새 영상을 넣은 뒤에는 Plex가 먼저 인식해야 합니다. MyTV의 목록 캐시는 45초이며, TV에서 작품을 선택해 둔 동안 60초마다 변경을 확인합니다. 포스터가 계속 보이지 않으면 Plex의 작품 매칭 상태와 파일 경로, 토큰 파일의 소유자 및 권한을 확인하세요. Plex 조회가 실패해도 파일 탐색과 원본 재생은 가능합니다.

## 6. 실제 시청 전 점검

| 시험 | 기대 결과 |
| --- | --- |
| 승인 없이 LG 홈에서 관리 앱 실행 | MyTV로 복귀합니다. LG 자체 잠금이 남아 있으면 먼저 LG 잠금이 표시될 수 있습니다. |
| TV가 꺼진 상태에서 5분 지급 후 부모폰 닫기 | 관리 대상 앱을 열기 전까지 5분이 유지됩니다. |
| YouTube에서 다른 관리 앱으로 이동 | 남은 시간이 이어지고 앱별 집계만 바뀝니다. |
| 잔여 시간 소진 | 경고 전송과 MyTV 복귀를 확인합니다. TV 전원은 유지됩니다. |
| HDMI 사용 중 | 승인 시간 때문에 HDMI 입력이 전환되거나 화면이 꺼지지 않아야 합니다. |
| TV 전원을 껐다가 켜기 | 홈과 시계가 먼저 뜨고 연결 확인 후 버튼이 활성화됩니다. |

문제가 생기면 부모폰 설정에서 **TV 제어 연결**과 **런처 등록**을 따로 확인하세요. TV 주소 변경, NAS 재시작, Wi-Fi 격리, 프록시의 전달 헤더를 확인한 뒤 재등록 여부를 판단합니다. 실제 제어를 중단하려면 `TV_CONTROL=observe`로 되돌린 뒤 컨테이너를 새 설정으로 시작하세요. 그러면 외부 앱 차단과 시간 만료 제어도 중단됩니다.
