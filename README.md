# Jira for Cursor

Jira 카드 내용을 Cursor AI 에이전트에게 전달하여 자동으로 코드를 수정할 수 있도록 도와주는 VS Code/Cursor 익스텐션이에요.

## 주요 기능

- 🔍 **Jira 이슈 검색 및 조회**: 내게 할당된 이슈 목록을 사이드바에서 확인
- 📋 **AI 에이전트용 복사**: 이슈 내용을 AI가 이해하기 쉬운 마크다운 형식으로 클립보드에 복사
- 🖥️ **이슈 상세 보기**: Webview에서 이슈 상세 정보 확인
- 🔗 **브라우저에서 열기**: Jira 웹에서 이슈 직접 확인

## 설치 방법

### 개발 모드로 실행

1. 저장소 클론
2. 의존성 설치: `npm install`
3. 컴파일: `npm run compile`
4. F5 키를 눌러 Extension Development Host 실행

### VSIX 패키지 설치

```bash
npm install -g @vscode/vsce
vsce package
```

생성된 `.vsix` 파일을 Cursor/VS Code에서 "Install from VSIX"로 설치하세요.

## 설정 방법

1. Command Palette(Cmd/Ctrl + Shift + P)에서 `Jira: Configure Connection` 실행
2. 아래 정보 입력:
   - **Jira URL**: `https://your-domain.atlassian.net`
   - **Email**: Jira 로그인 이메일
   - **API Token**: [Atlassian API 토큰](https://id.atlassian.com/manage-profile/security/api-tokens)에서 생성
   - **Default Project**: 기본 프로젝트 키 (선택사항)

## 사용 방법

### 이슈 검색 및 조회

1. 사이드바의 Jira 아이콘 클릭
2. "My Issues" 목록에서 이슈 선택
3. 또는 `Jira: Fetch Issue` 명령으로 이슈 검색

### AI 에이전트에게 이슈 전달

1. 이슈 상세 화면에서 "📋 AI 에이전트용 복사" 버튼 클릭
2. Cursor AI 채팅창에 붙여넣기 (Cmd/Ctrl + V)
3. AI가 이슈 내용을 이해하고 코드 수정을 제안해요!

### 예시 프롬프트

```
아래 Jira 이슈 내용을 바탕으로 필요한 코드 수정을 해주세요:

[붙여넣기한 이슈 내용]
```

## 커맨드 목록

| 커맨드                          | 설명                      |
| ------------------------------- | ------------------------- |
| `Jira: Configure Connection`    | Jira 연결 설정            |
| `Jira: Fetch Issue`             | 이슈 검색 및 선택         |
| `Jira: Fetch Issue by ID`       | 이슈 키로 직접 조회       |
| `Jira: Copy Issue for AI Agent` | 이슈 내용을 AI용으로 복사 |
| `Jira: List My Issues`          | 내게 할당된 이슈 새로고침 |

## AI 에이전트용 복사 형식 예시

```markdown
# PROJ-123: 사용자 프로필 페이지 버그 수정

🔗 **URL**: https://your-domain.atlassian.net/browse/PROJ-123
📋 **Type**: Bug
📊 **Status**: In Progress
⚡ **Priority**: High
👤 **Assignee**: 홍길동
📝 **Reporter**: 김철수

## Description

프로필 페이지에서 사용자 이름이 올바르게 표시되지 않는 문제가 있습니다.
현재 이름 대신 이메일이 표시되고 있습니다.

## Acceptance Criteria

- [ ] 프로필 페이지에 사용자 이름이 정확히 표시됨
- [ ] 이름이 없는 경우 이메일로 폴백

---

> 💡 **AI Agent Instructions**: 위 Jira 이슈 내용을 바탕으로 필요한 코드 수정을 진행해주세요.
```

## 개발

```bash
# 의존성 설치
npm install

# 컴파일
npm run compile

# 감시 모드
npm run watch

# 린트
npm run lint
```

## 라이선스

MIT
