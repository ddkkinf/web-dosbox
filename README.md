# Web DOSBox Player

웹 브라우저에서 실행되는 로컬 연동형 클래식 DOS 게임 플레이어 및 런처입니다.  
`js-dos (v6.22)` WebAssembly 에뮬레이터를 기반으로 동작하며, **게임 파일과 세이브 데이터는 레포지토리나 서버에 저장하지 않고 오직 사용자의 로컬 폴더에서만 직접 읽고 저장**합니다.

## ✨ 주요 기능
- **GitHub Pages에서 로컬 폴더 / Google Drive 선택 연결**:
  - **로컬 폴더 모드**: 내 컴퓨터의 DOS 게임 폴더(예: `~/games/dos-box`)를 직접 선택해 실행 및 세이브 동기화
  - **Google Drive 모드**: 각자 본인의 Google 계정으로 로그인해 본인 드라이브의 `Web-DOSBox/` 폴더에서 브라우저 로컬 캐시(IndexedDB)로 내려받아 실행하고, 변경된 세이브를 본인 Google Drive로 자동 업로드
- **로컬 개발 서버 자동 마운트 (`~/games/dos-box`)**: `npm run dev` 실행 시 `${HOME}/games/dos-box` 디렉터리를 자동 스캔 및 실시간 세이브 동기화
- **실행 파일 자동 탐색 및 패치/모드 묶어보기**: 폴더 내 `.BAT`, `.COM`, `.EXE` 실행 파일 자동 감지 및 대항해시대 2 등 패치/외전 버전 통합 카드 지원
- **한글 IME 방어 & 통합 도스 키 매핑**: macOS 한/영 전환 상태에서도 모든 키 정상 입력, 8방향 텐키리스(`UIO/JKL/M,.`) `NUM` 토글, 저지연 오디오
- **자동 런처 복귀**: 게임 내에서 정상 종료 시 도스 프롬프트에 머물지 않고 런처 화면으로 자동 복귀

## ☁️ Google Drive 연동 설정 (OAuth Client ID)

각 사용자가 **본인의 Google Drive**에 로그인할 수 있게 하려면 Google Cloud Console에서 웹 OAuth 2.0 Client ID를 1회 발급해야 합니다.

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트 생성 → **Google Drive API** 사용 설정
2. **OAuth 동의 화면** 구성 (외부, 스코프: `https://www.googleapis.com/auth/drive.file`, `userinfo.email`, `userinfo.profile`)
3. **사용자 인증 정보 → OAuth 클라이언트 ID 만들기 (웹 애플리케이션)**
   - 승인된 JavaScript 원본에 실행 URL 추가 (예: `http://localhost:5173`, `https://ddkkinf.github.io`)
4. 발급된 Client ID를 아래 중 한 곳에 설정:
   - 로컬 개발: 프로젝트 루트 `.env.local`에 `VITE_GOOGLE_CLIENT_ID=<발급받은 ID>` 추가
   - GitHub Pages 배포: 레포지토리 `Settings → Secrets and variables → Actions → Variables`에 `VITE_GOOGLE_CLIENT_ID` 등록
   - 또는 웹 화면 `Google Drive → ⚙️ Client ID`에서 브라우저에 직접 입력해 바로 테스트 가능

## 🌐 GitHub Pages에서 바로 사용하기

1. 배포된 페이지(`https://ddkkinf.github.io/web-dosbox/`)에 접속합니다. (Chrome / Edge 등 File System Access API 지원 브라우저 권장)
2. **`로컬 게임 폴더 선택하기`** 버튼을 클릭해 내 컴퓨터에 게임이 들어 있는 폴더(예: `~/games/dos-box`)를 선택합니다.
3. 게임 내에서 저장하면 선택한 로컬 폴더 안의 세이브 파일에 즉시 반영됩니다.

## 🚀 로컬에서 직접 실행하기

```bash
# 개발 서버 시작 (기본 경로: ~/games/dos-box)
npm run dev

# 다른 로컬 경로를 지정하여 실행하고 싶을 때
GAMES_DIR=/path/to/dos-games npm run dev

# 프로덕션 빌드 및 미리보기 서버 실행
npm run build
npm run preview
```

## 🎮 로컬 게임 폴더 구성 방법

1. 소장 중인 DOS 게임 폴더를 로컬 폴더(예: `~/games/dos-box/sam3/`)에 넣습니다.
2. (선택) 게임 폴더 안에 `cover.png`(또는 `.jpg`, `.webp`) 이미지를 넣으면 런처 카드 썸네일로 표시됩니다. (플레이 중 좌측 상단 `≡` 메뉴에서 현재 화면을 `cover.png`로 바로 저장할 수도 있습니다.)
3. (선택) `game.json` 파일을 넣으면 제목, 설명, 기본 실행 파일, CPU cycles 등을 지정할 수 있습니다:
   ```json
   {
     "title": "삼국지 3",
     "originalTitle": "Romance of the Three Kingdoms III",
     "releaseYear": 1994,
     "developer": "KOEI",
     "genre": "역사 전략 시뮬레이션",
     "entry": "KOEI.COM",
     "saveFile": "SANGOKU3.SAV"
   }
   ```
