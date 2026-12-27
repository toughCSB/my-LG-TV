# MyTV 매니저 · LG webOS TV 커스텀 홈

**LG 스마트 TV도 직접 커스텀할 수 있습니다.** [2017년형 LG SJ8570](https://www.lg.com/ca_en/tv-soundbars/nanocell/75sj8570/)에 우리 가족을 위한 홈 앱을 만들어 설치했습니다. 리모컨으로 자주 쓰는 앱을 열고, NAS에 있는 영화를 포스터로 고르고, 부모폰으로 시청 시간을 승인합니다.

## TV 앱 다운로드

**MyTV 매니저 v0.4.19** · PC에서 TV 모델에 맞는 IPK 한 개를 받으세요. 소스 코드를 빌드할 필요가 없습니다.

| 다운로드 | 사용할 환경 |
| --- | --- |
| **[SJ8570 거실용 IPK 내려받기](https://github.com/toughCSB/my-LG-TV/releases/download/v0.4.19/com.private.onair_0.4.19_all.ipk)** · 38.6 MB | 거실용 서버와 연결합니다. 시청 시간 관리와 My Video의 Plex 포스터 보기를 지원합니다. |
| [OLED48C2 시험용 IPK 내려받기](https://github.com/toughCSB/my-LG-TV/releases/download/v0.4.19/com.private.onair.c2_0.4.19_all.ipk) · 39.0 MB | 별도 48C2 시험 서버가 필요합니다. 전원 끄기와 HDMI 전환은 차단됩니다. |

[빌드 없이 설치하는 방법](docs/SETUP.md#빌드-없이-ipk-설치하기) · [릴리스 안내](https://github.com/toughCSB/my-LG-TV/releases/tag/v0.4.19) · [SHA-256 확인값](https://github.com/toughCSB/my-LG-TV/releases/download/v0.4.19/SHA256SUMS.txt)

IPK에는 TV 앱만 들어 있습니다. TV 설치에는 **LG Developer Mode**, 시청 승인과 NAS 영상 재생에는 **같은 네트워크의 MyTV 관리 서버**가 필요합니다. 다른 TV 모델은 [호환 조건](#우리-집-lg-tv에서도-가능할까요)을 먼저 확인하세요.

## NAS 관리 서버 다운로드

**시놀로지 DS923+라면 [① AMD64 이미지](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/mytv-manager-0.4.19-linux-amd64.tar)와 [② 설치 설정 파일](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/docker-compose.yml) 두 개만 받으세요.** Docker 이미지에 Node.js와 관리 서버, 부모폰 웹앱이 들어 있습니다. NAS에 Node.js를 따로 설치할 필요가 없습니다.

[ARM64 이미지](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/mytv-manager-0.4.19-linux-arm64.tar) · [시놀로지 설치 순서](#시놀로지-nas에-관리-서버-설치하기) · [AI에 물어볼 때](#설치가-어렵다면-ai에-이렇게-요청하세요) · [서버 릴리스](https://github.com/toughCSB/my-LG-TV/releases/tag/server-v0.4.19) · [SHA-256](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/SHA256SUMS.txt)

![MyTV 홈. 서울 시각과 강남구 이틀 예보, 다섯 개 앱과 시간 요청 바로가기](docs/screenshots/tv-home.jpg)

[PC에서 먼저 체험하기](#내-pc에서-체험하기) · [TV에 설치하기](docs/SETUP.md#4-sj8570에-tv-앱-설치) · [Plex 포스터 보기](#4-plex로-영화-포스터와-작품-정보를-불러옵니다) · [환경별 수정 지점](#우리-집과-환경이-다르다면)

## 우리 집 LG TV에서도 가능할까요?

TV 앱 스토어에서 **Developer Mode**를 검색해 보세요. 이 앱을 설치할 수 있는 LG webOS TV라면 [HTML·CSS·JavaScript로 만든 웹 앱](https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine)을 TV에 직접 설치해 볼 수 있습니다. MyTV도 이 방식으로 설치합니다. 루팅은 필요 없고, 리모컨의 홈 버튼과 LG 홈은 그대로 남습니다.

**2017년형 webOS 3.5 TV에서도 동작했습니다.** 그래서 Developer Mode를 지원하는 대부분의 LG webOS TV에서 비슷한 홈 앱을 만들 수 있을 것으로 기대합니다. MyTV를 실제로 설치해 본 모델은 **거실 SJ8570**과 **개발용 OLED48C2**입니다. 다른 모델은 앱 설치 후에도 앱 실행·종료 권한과 동영상 재생 성능을 따로 확인해야 합니다. 공개본은 기본적으로 TV 상태만 관찰하며 [등록된 모델](server/tv.js)에서만 제어를 허용합니다.

### 처음 설치하는 순서

1. **TV에서 개발자 모드 켜기** — [LG 개발자 계정](https://webostv.developer.lge.com/)을 만들고 TV 앱 스토어에서 **Developer Mode**를 설치합니다. 앱에서 로그인한 뒤 **Dev Mode Status**를 켜면 TV가 재부팅됩니다.
2. **PC에서 설치 파일 받기** — PC와 TV를 같은 네트워크에 연결합니다. [모델에 맞는 IPK](#tv-앱-다운로드)와 PC용 [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop/releases/latest)를 내려받습니다.
3. **TV에 설치하기** — TV의 Developer Mode 앱에서 **Key Server**를 켭니다. PC의 webOS Dev Manager에 TV의 IP와 **Passphrase**를 입력해 연결하고 **Apps → Install**에서 내려받은 IPK를 선택합니다. [단계별 안내](docs/SETUP.md#빌드-없이-ipk-설치하기)
4. **가족 기기 연결하기** — [NAS에 관리 서버를 설치](#시놀로지-nas에-관리-서버-설치하기)하고 부모폰을 등록합니다. 부모폰에서 발급한 **8자리 연결 번호**를 TV의 MyTV 앱에 입력하면 됩니다.

처음엔 [홈 화면 스타일](tv/screen.css)에서 배경색이나 버튼 크기를 바꿔 다시 빌드해 보세요. 앱 바로가기는 [서비스 목록](tv/services.cjs)과 [홈 화면 코드](tv/screen.js)의 `home()`에서 구성합니다.

> [!TIP]
> [LG 공식 설치 안내](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app)에 따라 **Remain Session**이 만료되기 전에 TV를 인터넷에 연결하고 **EXTEND**를 누르세요. 개발자 모드가 해제되면 이 방식으로 설치한 앱이 삭제됩니다.

> [!IMPORTANT]
> 이 프로젝트는 **Synology DS923+ 한 대, LG SJ8570 한 대, Android 휴대폰 두 대가 같은 집 네트워크에 있는 환경**에 맞춰 만들었습니다. NAS가 켜져 있어야 하며 TV와 부모폰이 서로 다른 망에 있으면 예제를 그대로 사용할 수 없습니다. 기본 설정은 관찰 모드입니다. 다른 TV 모델을 쓰면 제어 코드와 실제 동작을 먼저 확인하세요.

## 시놀로지 NAS에 관리 서버 설치하기

DSM 7.2 이상에서 **패키지 센터 → Container Manager**를 설치할 수 있는 NAS를 기준으로 설명합니다. 이 예제는 거실 SJ8570용입니다. NAS와 TV는 같은 집 네트워크에 두고 부모폰은 집 Wi-Fi에 연결합니다. 공유기에서 외부 포트를 열 필요가 없습니다.

### 1. NAS에 맞는 이미지 한 개 고르기

| NAS의 CPU 아키텍처 | 받을 파일 |
| --- | --- |
| `x86_64` · Intel 또는 AMD 64비트, DS923+ 포함 | [mytv-manager-0.4.19-linux-amd64.tar](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/mytv-manager-0.4.19-linux-amd64.tar) |
| `aarch64` · ARM 64비트, Container Manager 지원 모델 | [mytv-manager-0.4.19-linux-arm64.tar](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/mytv-manager-0.4.19-linux-arm64.tar) |

[시놀로지 모델별 CPU 표](https://kb.synology.com/ko-kr/DSM/tutorial/What_kind_of_CPU_does_my_NAS_have)에서 모델명을 검색하거나 NAS 터미널에서 `uname -m`을 실행합니다. 32비트 ARM용 이미지는 제공하지 않습니다. 두 이미지의 크기는 각각 약 194 MB입니다. **선택한 TAR 파일은 압축을 풀지 마세요.** 두 모델 모두 [docker-compose.yml](https://github.com/toughCSB/my-LG-TV/releases/download/server-v0.4.19/docker-compose.yml)을 함께 받습니다.

### 2. 설정과 시청 기록을 저장할 폴더 만들기

1. DSM **File Station**에서 `docker` 공유 폴더 아래에 `mytv`를 만들고 그 안에 `data`를 만듭니다. 예시 경로는 `/volume1/docker/mytv/data`입니다. 프로젝트 폴더는 `mytv`, 그 안의 `data`는 등록 정보와 시청 기록을 보관할 위치입니다.
2. 관리 서버를 실행할 NAS 계정에 프로젝트 경로를 열 수 있는 권한과 `data` 폴더 **읽기·쓰기** 권한을 줍니다. 영상 폴더에는 **읽기** 권한만 줍니다. 다른 사용자가 `data`를 열 수 없도록 보호하세요.
3. NAS 터미널에서 `id mytv`를 실행합니다. `mytv`는 사용할 NAS 계정명으로 바꿉니다. 출력이 `uid=1026(mytv) gid=100(users)`라면 다음 단계의 값은 `1026:100`입니다. 계정마다 숫자가 다릅니다.

### 3. 이미지 가져오기와 프로젝트 생성

1. **Container Manager → 이미지 → 작업 → 가져오기 → 파일에서 추가**에서 PC에 받은 `.tar`를 선택합니다. 이미지 목록에 `localhost/mytv-manager`와 태그 `0.4.19`가 표시되는지 확인합니다. [시놀로지 이미지 관리 안내](https://kb.synology.com/index.php/ko-kr/DSM/help/ContainerManager/docker_image?version=7)
2. **프로젝트 → 생성**을 누릅니다. 이름은 `mytv`, 경로는 위에서 만든 `/volume1/docker/mytv`로 지정합니다. 원본에서 `docker-compose.yml`을 업로드하거나 [설정 파일 내용](deploy/synology/docker-compose.yml)을 편집기에 붙여 넣습니다. [시놀로지 프로젝트 안내](https://kb.synology.com/index.php/ko-kr/DSM/help/ContainerManager/docker_project?version=7)
3. 시작 전에 아래 **세 값**을 수정합니다. NAS와 TV는 공유기에서 주소를 예약해 두면 재연결이 편합니다. NAS 주소를 적는 줄의 `&nas`와 다음 줄의 `*nas`는 두 곳에서 같은 주소를 쓰게 하는 YAML 문법입니다. 그대로 두세요.

| 설정 파일에서 찾을 줄 | 바꿀 값 |
| --- | --- |
| `user: "1026:100"` | 앞에서 확인한 NAS 서비스 계정의 UID와 GID |
| `PARENT_BIND: &nas "192.168.50.10"` | NAS의 실제 집 안 IPv4 주소 |
| `TV_HOST: "192.168.50.20"` | TV 네트워크 설정에 표시된 IPv4 주소 |

4. 처음에는 `TV_CONTROL: "observe"`를 유지합니다. 아래 영상 폴더 설정은 나중에 해도 됩니다. Web Station 포털 설정은 건너뛰고 프로젝트를 시작합니다. 예제는 호스트 네트워크를 사용하므로 별도 포트 매핑이 필요 없습니다.
5. **컨테이너** 목록에서 `onair` 서비스가 실행 중인지 확인합니다. TV에 기기 제어 요청이 뜨면 방금 설치한 NAS에서 보낸 것인지 확인하고 허용하세요. 부모폰의 Chrome에서 `http://192.168.50.10:4382`를 열어 등록 화면을 확인합니다. 예시 IP를 실제 NAS 주소로 바꾸세요.

> [!IMPORTANT]
> `localhost/mytv-manager:0.4.19`는 가져온 이미지의 로컬 이름입니다. 이미지 파일을 먼저 가져와야 합니다. 이미 MyTV 서버를 운영 중이라면 같은 포트로 두 번째 서버를 시작하지 마세요. 등록 정보가 들어 있는 기존 데이터 폴더는 그대로 보존하세요.

### 4. 부모폰 등록과 TV 연결

**부모폰**에서 사용하는 주소의 포트는 **4382**, **TV**에서 사용하는 주소의 포트는 **4381**입니다. 기본 HTTP 연결은 암호화되지 않습니다. 설치형 PWA를 사용할 경우 [내부 HTTPS 설정](docs/SETUP.md#선택-사항--chrome-설치형-웹앱)을 먼저 하고 해당 주소에서 등록하세요.

1. **Container Manager → 컨테이너 → 실행 중인 MyTV 컨테이너 → 작업 → 터미널 열기**에서 새 셸(`/bin/sh`)을 만듭니다. [시놀로지 컨테이너 안내](https://kb.synology.com/index.php/ko-kr/DSM/help/ContainerManager/docker_container?version=7)
2. 아래 명령을 **컨테이너 터미널에서 한 줄씩** 실행합니다. 엄마와 아빠의 번호를 각각 해당 폰에 10분 안에 입력합니다. 사용할 폰만 등록해도 됩니다. 마지막 명령은 TV에서 부모 모드를 사용할 때만 실행합니다.

```sh
cd /app
node scripts/parents.js mom
node scripts/parents.js dad
node scripts/parents.js init-pin
```

3. 부모폰 설정에서 제어 대상 TV를 확인합니다. **SJ8570 계열임을 확인한 뒤** 프로젝트의 YAML 편집기에서 `TV_CONTROL: "observe"`를 `TV_CONTROL: "SJ8570"`으로 바꾸고 변경을 적용해 컨테이너를 다시 만듭니다. 데이터 경로는 유지합니다. 다른 모델은 [환경별 수정 지점](#우리-집과-환경이-다르다면)을 참고하세요.
4. 부모폰에서 **설정 → 기기 연결 → TV 런처 → 번호 발급**을 누릅니다. TV의 MyTV 앱에서 `http://192.168.50.10:4381`의 IP를 실제 NAS 주소로 바꿔 입력하고 **8자리 연결 번호**를 3분 안에 입력합니다.
5. 부모폰에서 5분을 미리 승인하고 YouTube를 켜 보세요. 시간이 줄고 만료 시 MyTV로 돌아오는지 확인하세요. 미승인 실행, HDMI 보호까지 확인하기 전에는 기존 TV 잠금을 유지하세요.

### 5. My Video에 영상 폴더 연결하기

처음에는 네 분류가 비어 있습니다. YAML의 `volumes` 아래에서 사용할 항목의 줄 앞에 있는 `#`을 지우고 **첫 번째 콜론 왼쪽 경로만** 본인 NAS에 실제로 존재하는 영상 폴더로 바꿉니다. 예를 들어 영화만 공유한다면 다음 줄 하나를 활성화합니다.

```yaml
      - "/volume1/video/movies:/media/21.MOVIE:ro"
```

기존 `./data` 연결과 `:ro`는 유지하세요. 나머지 분류는 필요할 때 같은 방식으로 연결합니다. NAS 전체를 마운트하지 마세요. 프로젝트에 변경 사항을 적용하고 시청 승인 후 **My Video**를 엽니다.

**Plex는 선택 사항**입니다. 같은 NAS에서 Plex를 쓰고 [경로 매칭 조건](docs/SETUP.md#plex-포스터-연결)을 충족하면 프로젝트 폴더의 `.mytv-plex` 파일을 서버 계정만 읽을 수 있도록 준비하고 YAML의 마지막 토큰 마운트 줄을 활성화합니다. 경로가 다르면 원본 파일 탐색은 가능해도 포스터가 표시되지 않을 수 있습니다.

<details>
<summary>실행이 안 될 때와 업데이트할 때 확인할 것</summary>

| 증상 | 확인할 곳 |
| --- | --- |
| 이미지 다운로드 오류 또는 `exec format error` | 이미지 탭에서 CPU에 맞는 TAR를 가져왔는지, 이름과 버전이 YAML과 같은지 확인합니다. |
| `EACCES` 또는 `permission denied` | `user` 숫자와 `data` 폴더 권한을 확인합니다. 루트 계정으로 바꾸거나 모든 사용자에게 쓰기 권한을 주지 마세요. |
| `EADDRNOTAVAIL` 또는 `EADDRINUSE` | NAS 주소가 맞는지, 기존 MyTV나 다른 서비스가 4381·4382 포트를 사용 중인지 확인합니다. |
| 폰에서 접속할 수 없음 | 폰과 NAS의 사설 IPv4 앞 세 묶음이 같은지, 게스트 Wi-Fi 격리나 NAS 방화벽이 차단하는지 확인합니다. |
| 시청 제어가 안 됨 | 관찰 모드인지, TV 기기 제어와 앱 등록을 각각 완료했는지 확인합니다. 연결이 끊기면 외부 앱을 즉시 차단할 수 없습니다. |

업데이트 전에는 프로젝트를 중지하고 `data`와 YAML을 안전하게 백업합니다. 새 이미지를 가져와 YAML의 이미지 태그를 바꾸고 기존 데이터 경로로 프로젝트를 다시 시작합니다. 이전 이미지는 정상 동작을 확인할 때까지 보관합니다.

</details>

### 설치가 어렵다면 AI에 이렇게 요청하세요

```text
https://github.com/toughCSB/my-LG-TV 의 README와 deploy/synology/docker-compose.yml을 읽고,
내 시놀로지 NAS에 MyTV 관리 서버를 빌드 없이 설치하도록 한 단계씩 안내해 줘.
NAS 모델과 DSM 버전, TV 모델, 내부 IP, 서비스 계정 UID:GID, 공유할 폴더를 먼저 물어보고
맞는 이미지 링크와 내 환경용 YAML을 만들어 줘. 처음엔 observe로 두고 부모폰 등록과 TV 연결까지 도와줘.
비밀번호·PIN·토큰은 묻지 말고 외부 포트 개방이나 기존 데이터 삭제는 하지 마.
```

## 가족이 사용하는 방법

아이가 30분을 승인받고 YouTube에서 10분을 본 뒤 Netflix로 옮기면 20분이 남습니다. My Video에서 집에 있는 영화를 볼 때도 같은 시간을 씁니다.

### 1. TV에서 시간을 요청합니다

홈에서 리모컨으로 **Netflix**에 초점을 맞추면 배경이 바뀝니다. 아래는 거실에 설치한 MyTV의 선택 화면입니다. 선택한 Netflix 버튼에 흰 테두리가 보이고, 제목 아래에 현재 할 수 있는 동작이 표시됩니다.

![MyTV 홈에서 Netflix를 선택해 작품 모음 배경과 시청 요청 버튼이 표시된 모습](docs/screenshots/netflix-focus.jpg)

OK를 누르면 **1시간**, **30분**, **기타** 중 하나를 선택합니다. 기타에서는 방향키로 5분씩 조절합니다. 부모가 60초 안에 승인하면 선택했던 앱이 열립니다. 응답이 없으면 요청은 취소됩니다.

| Netflix에서 OK를 누른 직후 | YouTube에서 OK를 누른 직후 |
|:---:|:---:|
| ![Netflix 시청 시간 선택 화면](docs/screenshots/netflix-request.jpg) | ![YouTube 시청 시간 선택 화면](docs/screenshots/tv-request.jpg) |

### 2. 부모폰에서 승인하고 남은 시간을 조절합니다

| 승인 요청 | 시청 중 | 앱별 통계 |
|:---:|:---:|:---:|
| <img src="docs/screenshots/phone-approval.jpg" width="255" alt="부모폰에서 60분 요청을 거절하거나 시간을 바꾸거나 승인하는 화면"> | <img src="docs/screenshots/phone-time.jpg" width="255" alt="YouTube 시청 중 잔여 시간과 5·10·30분 추가 및 차감 버튼"> | <img src="docs/screenshots/phone-stats.jpg" width="255" alt="최근 7일 총량과 날짜별 막대그래프 및 앱별 사용량"> |
| 그대로 승인하거나 시간을 바꿉니다. | 5·10·30분씩 더하거나 뺍니다. | 오늘, 최근 7일, 30일을 비교합니다. |

- **미리 승인**할 수 있습니다. TV가 꺼져 있거나 MyTV 홈에 머무는 동안에는 차감하지 않습니다. 관리 대상 앱이 화면에 올라가면 차감이 시작됩니다.
- **LG 홈이나 전용 버튼**으로 관리 앱을 열어도 NAS가 같은 잔여 시간을 적용합니다. 승인 없이 진입하면 MyTV로 복귀를 시도합니다.
- **시간 만료** 때는 MyTV로 돌아오고 전원은 유지합니다. 시청 중 부모폰에서 **즉시 종료**를 확인하면 앱 종료와 전원 끄기를 요청합니다. HDMI 입력은 보호합니다.
- **부모 모드**는 MyTV 홈에서 리모컨 OK를 2초간 누른 뒤 별도 PIN을 입력합니다. 시간 제한과 자녀 통계에서 제외되며 직접 종료, 대기, 전원 끄기, HDMI 전환, 연결 단절 시 해제됩니다.
- **시청 규칙**은 기본으로 꺼져 있습니다. 부모가 직접 승인한 시간만 부여하고, 필요할 때 설정에서 규칙을 펼쳐 켤 수 있습니다.

### 3. My Video에서 NAS 영상을 봅니다

![영화, 국내 드라마, 해외 드라마, TV 예능을 리모컨으로 탐색하는 My Video 보관함](docs/screenshots/my-video.jpg)

최근에 연 분류부터 탐색하고, 영화 폴더에서는 최신영화·올드무비·한국영화·동양영화·소장용영화를 고릅니다. NAS는 허용한 폴더의 파일을 읽기 전용으로 제공하고 TV가 원본을 재생합니다. NAS에서 영상을 다시 인코딩하지 않습니다.

<details>
<summary>영화 하위 분류 화면과 리모컨 조작 보기</summary>

![My Video 안의 영화 하위 분류 다섯 개와 선택한 최신영화의 배경](docs/screenshots/movies.jpg)

| 리모컨 | 동작 |
| --- | --- |
| 방향키와 OK | 항목 이동과 선택 |
| 뒤로 | 상위 화면으로 이동 |
| 재생 중 ▲ / ▼ | 재생바 표시 / 숨김 |
| 재생 중 1~5 / 0 | 1.1~1.5배 / 2배 요청 |
| 재생 중 9 | 원래 속도 |
| 재생 중 7 / 8 | 이전 / 다음 영상 |
| 빨강 / 초록 | 화면비 / 자막 |

배속은 파일 형식, 음성 코덱, 프레임률과 TV 성능에 따라 제한됩니다. 고급 배속 재생 경로는 48C2 시험판에서 개발했으며 SJ8570의 4K 2배속은 보장하지 않습니다.

</details>

### 4. Plex로 영화 포스터와 작품 정보를 불러옵니다

**0.4.19부터 거실 SJ8570에서도 48C2와 같은 Plex 포스터 보기를 지원합니다.** 시청 승인 후 **My Video → 영화 → 최신영화**를 열고 리모컨 좌우 버튼으로 영화를 골라 보세요. 선택한 작품에 맞춰 배경, 장르, 개봉 연도, 상영 시간과 줄거리가 바뀝니다.

![My Video 포스터 보기. 그래비티, 듄, 라라랜드, 매트릭스, 아바타, 컨택트 중 듄을 선택한 화면](docs/screenshots/plex-posters.jpg)

| 리모컨 1 · 목록 보기로 전환 | 리모컨 0 · 작품 상세 정보 |
|:---:|:---:|
| ![목록 보기에서 듄에 초점을 맞춘 화면](docs/screenshots/plex-list.jpg) | ![듄 포스터, 장르와 149분의 상영 시간이 나오는 상세 화면](docs/screenshots/plex-details.jpg) |

작품 목록에서 **1**은 포스터·목록 전환, **2**는 정렬, **0**은 상세 정보입니다. 재생 중에는 **0**으로 2배속을 요청합니다.

[Plex 연동을 설정](docs/SETUP.md#plex-포스터-연결)하면 NAS가 허용한 네 폴더 안에서 Plex Media Server와 파일 경로가 일치하는 작품을 찾습니다. 새 영상은 Plex가 스캔한 뒤 폴더를 다시 열거나 작품 목록이 자동 갱신될 때 반영됩니다. Plex가 꺼져 있거나 매칭 정보가 없어도 파일명과 기본 표지로 탐색할 수 있습니다.

<details>
<summary>화면 캡처와 이미지 출처</summary>

- 홈과 부모폰은 공개본에서 캡처했습니다. YouTube·Netflix·쿠팡플레이·Plex 로고와 Synology DS923+ 사진은 거실 설치본과 같은 파일을 사용합니다. [출처와 SHA-256](tv/art/sources.json)을 확인할 수 있습니다.
- Netflix 선택 화면은 [Netflix 한국 홈페이지](https://www.netflix.com/kr/)의 작품 모음 배경을 사용한 개인 설치본을 PC에서 실행해 캡처했습니다. 공개 패키지의 앱별 배경과 드라마 폴더에는 프로젝트용 이미지를 사용합니다.
- Plex 화면은 NAS의 Plex에서 읽은 영화 여섯 편의 포스터와 메타데이터를 48C2용 My Video에 넣어 PC에서 캡처했습니다. 파일명과 용량, 시청 시간, 승인 상태는 예시입니다. 원본 영상이나 계정 정보는 저장소에 포함하지 않습니다.

</details>

## 실제 집의 구성

```mermaid
flowchart LR
    subgraph LAN["집 안의 같은 IPv4 네트워크"]
        A["엄마 · 아빠 갤럭시<br/>Chrome PWA"] -->|"승인 · 시간 변경"| P["DSM HTTPS 역방향 프록시"]
        P -->|"127.0.0.1:4381"| N["DS923+ · Docker<br/>Node.js 관리 서버"]
        N -->|"상태 · 요청 알림"| A
        N <-->|"SSAP · 현재 앱 및 제어"| T["LG SJ8570<br/>LG 홈 · 외부 앱"]
        L["MyTV 매니저<br/>webOS IPK"] <-->|"HTTP 4381 · 승인 및 원본 스트림"| N
        L -->|"앱 실행"| T
        D["허용한 영상 폴더 4개"] -->|"읽기 전용"| N
        M["같은 NAS의 Plex Media Server"] -->|"포스터 · 배경 · 작품 정보"| N
    end
    N -.->|"강남구 고정 좌표"| W["Open-Meteo"]
```

| 구성 | 이 집에서 하는 일 |
| --- | --- |
| LG 75SJ8570-UB | 거실에서 사용하는 TV입니다. MyTV는 설치형 webOS 앱이며 LG 홈과 리모컨의 홈 버튼은 그대로 존재합니다. |
| Synology DS923+ | 승인, 남은 시간, 앱별 통계, 전원 신호 감지와 종료 제어를 담당합니다. 부모폰을 닫아도 타이머가 작동합니다. |
| Plex Media Server | 선택 사항입니다. NAS 안에서 작품 정보를 읽고, 동영상은 My Video가 원본 파일을 직접 재생합니다. |
| 갤럭시 두 대 | 같은 집 Wi-Fi에서 각자 한 번 등록합니다. 앱이 보일 때 상태를 받고, 숨기면 연결을 닫습니다. Tailscale이나 별도 APK가 필요하지 않습니다. |
| 내부 DNS와 DSM | 집 안 전용 이름과 유효한 HTTPS 인증서로 Chrome 설치형 웹앱을 제공합니다. 공개 예제는 HTTP로도 시험할 수 있습니다. |
| LG OLED48C2KNA | 개발용 모니터입니다. 거실용과 앱 ID가 다르며 실수로 전원을 끄거나 HDMI를 전환하지 않도록 제한합니다. |

**시간을 세는 기준**은 외부 앱의 경우 TV가 보고한 현재 앱입니다. YouTube를 일시 정지하거나 앱 메뉴만 보고 있어도 앱이 앞에 있으면 차감될 수 있습니다. My Video는 실제 재생 신호로 집계합니다. 앱이 열려 있는 부모폰에는 요청이 표시되며, 집 안 전용 구성에서 폰을 닫은 동안 푸시 알림은 제공하지 않습니다.

> [!WARNING]
> NAS가 멈추거나 TV의 네트워크 연결·제어 권한이 끊기면 LG 홈에서 실행한 앱을 즉시 막을 수 없습니다. 이 제약을 감안해 LG 자체 앱 잠금 유지 여부를 결정하세요. 네트워크가 정상일 때도 전경 앱을 감지하고 복귀시키기까지 짧은 지연이 있습니다.

## 내 PC에서 체험하기

Node.js 22.14 이상과 npm을 준비합니다. 다음 명령은 PC의 가상 TV와 관리 화면만 실행합니다.

```sh
git clone https://github.com/toughCSB/my-LG-TV.git
cd my-LG-TV
npm ci
npm run demo
```

1. 같은 PC의 브라우저에서 [부모 관리 화면](http://127.0.0.1:4380/)과 [가상 TV](http://127.0.0.1:4380/tv/)를 각각 엽니다.
2. TV에서 YouTube를 선택해 30분을 요청합니다. 부모 화면에서 승인하고 잔여 시간과 현재 앱을 확인합니다.
3. 5분을 추가하고 다시 차감해 봅니다. 실기기 전원과 앱은 바뀌지 않습니다.

실제 TV와 연결할 때는 **[NAS 준비부터 부모폰 및 TV 등록까지](docs/SETUP.md)** 순서대로 진행하세요. 기본 앱은 [릴리스 IPK](https://github.com/toughCSB/my-LG-TV/releases/tag/v0.4.19)로 설치할 수 있습니다. 코드를 수정했다면 [직접 빌드하는 방법](docs/SETUP.md#pc에서-빌드하고-tv에-연결하기)을 따르세요.

## 우리 집과 환경이 다르다면

| 차이 | 먼저 확인하거나 바꿀 곳 |
| --- | --- |
| NAS 주소, TV 주소, 사용자 권한 | 이미지 설치는 [시놀로지 YAML](deploy/synology/docker-compose.yml), 소스 설치는 [환경 변수 예시](deploy/nas/.env.example)의 IP, UID, GID를 실제 값으로 교체합니다. |
| 다른 TV 모델 | [모델 확인 및 제어](server/tv.js)의 `controllable`, [앱 식별](tv/services.cjs), [TV 접속 허용 조건](server/app.js)을 확인합니다. 모델 검사를 없애면 예상하지 못한 기기를 제어할 수 있습니다. |
| 게스트 Wi-Fi, VLAN, 별도 서브넷 | 기본 부모폰 검사는 동일한 사설 IPv4 `/24`를 요구합니다. 네트워크 격리, 멀티캐스트, 프록시의 클라이언트 주소 전달도 확인합니다. |
| NAS 폴더 구성 | [이미지용](deploy/synology/docker-compose.yml) 또는 [소스용](deploy/nas/compose.yaml) 설정에서 원본 경로를 바꿉니다. 내부 경로까지 바꾸면 [TV 분류](tv/screen.js)의 `movieRoot`, `addShelf`, `collection`도 수정합니다. |
| 지역과 시간대 | [예보 조회](server/weather.js), [홈 시계와 날씨](tv/horizon.js), [날짜별 집계](server/time.js)의 서울 기준을 함께 검토합니다. |
| Plex 설치 위치와 라이브러리 경로 | [Plex 연동](server/plex.js)은 같은 NAS의 Plex와 지정한 네 폴더를 가정합니다. [경로 매칭과 토큰 권한](docs/SETUP.md#plex-포스터-연결)을 확인하세요. |

## 어디까지 확인했나

**NAS 이미지 0.4.19**는 두 CPU용 이미지의 레이어와 실행 파일, Compose 설정을 검사했습니다. 이미지에서 꺼낸 서버로 임시 부모폰 두 대의 등록, TV 연결, 승인 전후 미디어 접근과 재시작 후 등록 유지를 시험했습니다. 배포용 TAR를 실제 DSM에서 가져와 실행하는 과정은 아직 검증하지 못했습니다.

거실 SJ8570에서 TV를 끈 채 5분을 먼저 승인하고 부모폰을 닫은 뒤, LG 홈에서 YouTube를 직접 실행했습니다. NAS가 **300초**를 집계했고 1분 전 알림 요청을 기록했습니다. 만료 후 **약 0.45초** 뒤 MyTV 복귀를 확인했습니다. 이 결과는 해당 집에서의 한 차례 측정이며 다른 모델의 성능을 보장하지 않습니다.

**SJ8570과 Plex**도 실기기에서 확인했습니다. TV에 설치한 0.4.19의 파일 45개가 빌드 결과와 일치했고, 최신영화 화면에서 실제 포스터를 확인했습니다. 별도로 NAS에서 실제 Plex와 연결해 포스터 6장, 배경 1장과 줄거리 6건을 읽었습니다. 아래 자동 시험에서는 두 모델 모두 시청 승인이 끝나거나 HDMI로 전환되면 새 이미지 요청을 차단하는지 확인합니다.

공개본은 다음 명령으로 확인할 수 있습니다. 화면 시험에는 로컬 Chrome이 필요하며 테스트는 가상 응답과 임시 데이터를 사용합니다.

```sh
npm test
npm run test:ui
npm run build:tv
node tests/title-views.js --sj
npm run test:tv
node tests/parent-ui.js
npm run build:c2
npm run test:c2
node tests/title-views.js
```

공개본의 홈·요청·보관함·영화 화면을 다시 캡처하려면 `npm run build:tv` 후 `node scripts/screenshots.js`를 실행합니다. 부모폰 샘플 화면은 `node tests/parent-ui.js` 실행 후 `.local/parent-qa/session/`에서 확인할 수 있습니다.

---

개인 프로젝트입니다. LG전자 및 각 콘텐츠 서비스가 제공하거나 보증하는 제품이 아닙니다. 날씨 데이터는 [Open-Meteo](https://open-meteo.com/)를 사용합니다. 앱 이름과 상표는 각 권리자에게 귀속됩니다. 상담이나 문제 제보 시 등록 번호, 인증키, 사설 주소, 가족의 시청 기록은 가려 주세요.
