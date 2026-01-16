import * as vscode from "vscode";
import { JiraClient } from "../jira/client";

/**
 * 설정 페이지 패널
 */
export class SettingsPanel {
  public static currentPanel: SettingsPanel | undefined;
  private static readonly viewType = "jiraSettings";

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly jiraClient: JiraClient;
  private disposables: vscode.Disposable[] = [];
  private onSettingsChangedCallback: (() => void) | undefined;

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    jiraClient: JiraClient,
    onSettingsChanged?: () => void
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.jiraClient = jiraClient;
    this.onSettingsChangedCallback = onSettingsChanged;

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      (message) => this.handleMessage(message),
      null,
      this.disposables
    );
  }

  /**
   * 설정 패널 열기
   */
  public static async show(
    extensionUri: vscode.Uri,
    jiraClient: JiraClient,
    onSettingsChanged?: () => void
  ): Promise<SettingsPanel> {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    // 기존 패널이 있으면 포커스
    if (SettingsPanel.currentPanel) {
      SettingsPanel.currentPanel.panel.reveal(column);
      return SettingsPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      SettingsPanel.viewType,
      "Jira 설정",
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    SettingsPanel.currentPanel = new SettingsPanel(
      panel,
      extensionUri,
      jiraClient,
      onSettingsChanged
    );

    await SettingsPanel.currentPanel.render();
    return SettingsPanel.currentPanel;
  }

  private async render(): Promise<void> {
    const config = vscode.workspace.getConfiguration("jira");
    const baseUrl = config.get<string>("baseUrl", "");
    const email = config.get<string>("email", "");
    const apiToken = config.get<string>("apiToken", "");
    const allowedProjects = config.get<string[]>("allowedProjects", []);
    const defaultAssigneeFilter = config.get<string>(
      "defaultAssigneeFilter",
      "mine"
    );
    const issuesPerPage = config.get<number>("issuesPerPage", 50);
    const groupByStatus = config.get<boolean>("groupByStatus", true);
    const showSubtasks = config.get<boolean>("showSubtasks", true);

    // 프로젝트 목록 가져오기 (연결된 경우만)
    let projects: { key: string; name: string }[] = [];
    if (this.jiraClient.isConfigured()) {
      try {
        projects = await this.jiraClient.getProjects();
      } catch {
        // 실패해도 무시
      }
    }

    this.panel.webview.html = this.getSettingsHtml({
      baseUrl,
      email,
      apiToken,
      allowedProjects,
      defaultAssigneeFilter,
      issuesPerPage,
      groupByStatus,
      showSubtasks,
      projects,
    });
  }

  private async handleMessage(message: {
    command: string;
    baseUrl?: string;
    email?: string;
    apiToken?: string;
    allowedProjects?: string[];
    defaultAssigneeFilter?: string;
    issuesPerPage?: number;
    groupByStatus?: boolean;
    showSubtasks?: boolean;
  }): Promise<void> {
    if (message.command === "testConnection") {
      // 연결 테스트
      const tempClient = new JiraClient();
      const config = vscode.workspace.getConfiguration("jira");

      // 임시로 설정 저장
      await config.update(
        "baseUrl",
        message.baseUrl,
        vscode.ConfigurationTarget.Global
      );
      await config.update(
        "email",
        message.email,
        vscode.ConfigurationTarget.Global
      );
      await config.update(
        "apiToken",
        message.apiToken,
        vscode.ConfigurationTarget.Global
      );

      tempClient.loadConfig();

      try {
        const projects = await tempClient.getProjects();
        this.panel.webview.postMessage({
          command: "connectionResult",
          success: true,
          message: `연결 성공! ${projects.length}개의 프로젝트에 접근할 수 있어요.`,
          projects: projects,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        this.panel.webview.postMessage({
          command: "connectionResult",
          success: false,
          message: `연결 실패: ${msg}`,
        });
      }
    } else if (message.command === "saveSettings") {
      // 설정 저장
      const config = vscode.workspace.getConfiguration("jira");

      try {
        await config.update(
          "baseUrl",
          message.baseUrl,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "email",
          message.email,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "apiToken",
          message.apiToken,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "allowedProjects",
          message.allowedProjects,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "defaultAssigneeFilter",
          message.defaultAssigneeFilter,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "issuesPerPage",
          message.issuesPerPage,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "groupByStatus",
          message.groupByStatus,
          vscode.ConfigurationTarget.Global
        );
        await config.update(
          "showSubtasks",
          message.showSubtasks,
          vscode.ConfigurationTarget.Global
        );

        this.jiraClient.loadConfig();
        this.onSettingsChangedCallback?.();

        this.panel.webview.postMessage({
          command: "saveResult",
          success: true,
          message: "설정이 저장되었어요!",
        });

        vscode.window.showInformationMessage("Jira 설정이 저장되었어요!");
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        this.panel.webview.postMessage({
          command: "saveResult",
          success: false,
          message: `설정 저장 실패: ${msg}`,
        });
      }
    } else if (message.command === "cancel") {
      this.dispose();
    }
  }

  private getSettingsHtml(settings: {
    baseUrl: string;
    email: string;
    apiToken: string;
    allowedProjects: string[];
    defaultAssigneeFilter: string;
    issuesPerPage: number;
    groupByStatus: boolean;
    showSubtasks: boolean;
    projects: { key: string; name: string }[];
  }): string {
    return `
      <!DOCTYPE html>
      <html lang="ko">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          * {
            box-sizing: border-box;
          }
          body {
            padding: 20px;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
            line-height: 1.6;
            max-width: 800px;
            margin: 0 auto;
          }
          h1 {
            font-size: 1.5em;
            margin-bottom: 8px;
          }
          .subtitle {
            color: var(--vscode-descriptionForeground);
            margin-bottom: 24px;
          }
          .section {
            margin-bottom: 32px;
            padding: 20px;
            background-color: var(--vscode-editor-inactiveSelectionBackground);
            border-radius: 8px;
          }
          .section-title {
            font-size: 1.2em;
            font-weight: 600;
            margin-bottom: 16px;
            display: flex;
            align-items: center;
            gap: 8px;
          }
          .form-group {
            margin-bottom: 16px;
          }
          label {
            display: block;
            margin-bottom: 6px;
            font-weight: 500;
          }
          label .hint {
            font-weight: normal;
            color: var(--vscode-descriptionForeground);
            font-size: 12px;
          }
          input[type="text"],
          input[type="password"],
          input[type="number"],
          select {
            width: 100%;
            padding: 8px 12px;
            font-size: 14px;
            font-family: var(--vscode-font-family);
            color: var(--vscode-input-foreground);
            background-color: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 4px;
          }
          input:focus,
          select:focus {
            outline: none;
            border-color: var(--vscode-focusBorder);
          }
          .checkbox-group {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            max-height: 200px;
            overflow-y: auto;
            padding: 12px;
            background-color: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 4px;
          }
          .checkbox-item {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 12px;
            background-color: var(--vscode-badge-background);
            border-radius: 16px;
            font-size: 13px;
            cursor: pointer;
            transition: all 0.2s;
          }
          .checkbox-item:hover {
            opacity: 0.8;
          }
          .checkbox-item.checked {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
          }
          .checkbox-item input {
            margin: 0;
          }
          .toggle-group {
            display: flex;
            align-items: center;
            gap: 12px;
          }
          .toggle-switch {
            position: relative;
            width: 48px;
            height: 24px;
          }
          .toggle-switch input {
            opacity: 0;
            width: 0;
            height: 0;
          }
          .toggle-slider {
            position: absolute;
            cursor: pointer;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background-color: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 24px;
            transition: 0.3s;
          }
          .toggle-slider:before {
            position: absolute;
            content: "";
            height: 18px;
            width: 18px;
            left: 2px;
            bottom: 2px;
            background-color: var(--vscode-foreground);
            border-radius: 50%;
            transition: 0.3s;
          }
          input:checked + .toggle-slider {
            background-color: var(--vscode-button-background);
            border-color: var(--vscode-button-background);
          }
          input:checked + .toggle-slider:before {
            transform: translateX(24px);
            background-color: var(--vscode-button-foreground);
          }
          .actions {
            display: flex;
            gap: 12px;
            margin-top: 24px;
          }
          button {
            padding: 10px 20px;
            font-size: 14px;
            font-family: var(--vscode-font-family);
            border: none;
            border-radius: 4px;
            cursor: pointer;
          }
          button.primary {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
          }
          button.primary:hover {
            background-color: var(--vscode-button-hoverBackground);
          }
          button.secondary {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
          }
          button.secondary:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
          }
          button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
          }
          .message {
            padding: 12px;
            border-radius: 4px;
            margin-top: 12px;
            display: none;
          }
          .message.show {
            display: block;
          }
          .message.success {
            background-color: var(--vscode-inputValidation-infoBackground);
            border: 1px solid var(--vscode-inputValidation-infoBorder);
          }
          .message.error {
            background-color: var(--vscode-inputValidation-errorBackground);
            border: 1px solid var(--vscode-inputValidation-errorBorder);
            color: var(--vscode-errorForeground);
          }
          .api-token-link {
            color: var(--vscode-textLink-foreground);
            text-decoration: none;
          }
          .api-token-link:hover {
            text-decoration: underline;
          }
          .empty-projects {
            color: var(--vscode-descriptionForeground);
            font-style: italic;
            padding: 12px;
          }
          .warning {
            background-color: var(--vscode-inputValidation-warningBackground);
            border: 1px solid var(--vscode-inputValidation-warningBorder);
            padding: 12px;
            border-radius: 4px;
            margin-bottom: 16px;
            font-size: 13px;
          }
        </style>
      </head>
      <body>
        <h1>⚙️ Jira 설정</h1>
        <p class="subtitle">Jira 연결 및 확장 프로그램 설정을 관리해요</p>
        
        <div id="message" class="message"></div>
        
        <!-- 연결 설정 -->
        <div class="section">
          <div class="section-title">🔗 Jira 연결 설정</div>
          
          <div class="form-group">
            <label for="baseUrl">Jira URL</label>
            <input type="text" id="baseUrl" value="${this.escapeHtml(
              settings.baseUrl
            )}" placeholder="https://your-domain.atlassian.net">
          </div>
          
          <div class="form-group">
            <label for="email">이메일</label>
            <input type="text" id="email" value="${this.escapeHtml(
              settings.email
            )}" placeholder="your-email@example.com">
          </div>
          
          <div class="form-group">
            <label for="apiToken">
              API 토큰
              <span class="hint">
                (<a href="https://id.atlassian.com/manage-profile/security/api-tokens" class="api-token-link" target="_blank">토큰 생성하기</a>)
              </span>
            </label>
            <input type="password" id="apiToken" value="${this.escapeHtml(
              settings.apiToken
            )}" placeholder="API 토큰을 입력하세요">
          </div>
          
          <button type="button" class="secondary" onclick="testConnection()">🔌 연결 테스트</button>
        </div>
        
        <!-- 프로젝트 설정 -->
        <div class="section">
          <div class="section-title">📁 프로젝트 설정</div>
          
          <div class="warning">
            ⚠️ 선택한 프로젝트만 이슈 목록에 표시되고, 새 이슈 생성이 가능해요. 다른 프로젝트에 실수로 작성하는 것을 방지할 수 있어요.
          </div>
          
          <div class="form-group">
            <label>주로 사용하는 프로젝트 <span class="hint">(중복 선택 가능, 선택하지 않으면 전체 표시)</span></label>
            <div class="checkbox-group" id="projects-group">
              ${
                settings.projects.length > 0
                  ? settings.projects
                      .map(
                        (p) => `
                <label class="checkbox-item ${
                  settings.allowedProjects.includes(p.key) ? "checked" : ""
                }">
                  <input type="checkbox" name="allowedProjects" value="${this.escapeHtml(
                    p.key
                  )}" ${
                          settings.allowedProjects.includes(p.key)
                            ? "checked"
                            : ""
                        }>
                  ${this.escapeHtml(p.key)} - ${this.escapeHtml(p.name)}
                </label>
              `
                      )
                      .join("")
                  : '<div class="empty-projects">연결 테스트를 먼저 진행해주세요. 프로젝트 목록이 표시돼요.</div>'
              }
            </div>
          </div>
        </div>
        
        <!-- 표시 설정 -->
        <div class="section">
          <div class="section-title">👁️ 표시 설정</div>
          
          <div class="form-group">
            <label for="defaultAssigneeFilter">기본 담당자 필터</label>
            <select id="defaultAssigneeFilter">
              <option value="mine" ${
                settings.defaultAssigneeFilter === "mine" ? "selected" : ""
              }>내 이슈만</option>
              <option value="unassigned" ${
                settings.defaultAssigneeFilter === "unassigned" ? "selected" : ""
              }>담당자 없음</option>
              <option value="mine+unassigned" ${
                settings.defaultAssigneeFilter === "mine+unassigned"
                  ? "selected"
                  : ""
              }>내 이슈 + 담당자 없음</option>
              <option value="all" ${
                settings.defaultAssigneeFilter === "all" ? "selected" : ""
              }>전체</option>
            </select>
          </div>
          
          <div class="form-group">
            <label for="issuesPerPage">페이지당 이슈 수</label>
            <input type="number" id="issuesPerPage" value="${
              settings.issuesPerPage
            }" min="10" max="100">
          </div>
          
          <div class="form-group">
            <div class="toggle-group">
              <label class="toggle-switch">
                <input type="checkbox" id="groupByStatus" ${
                  settings.groupByStatus ? "checked" : ""
                }>
                <span class="toggle-slider"></span>
              </label>
              <label for="groupByStatus">상태별로 그룹화</label>
            </div>
          </div>
          
          <div class="form-group">
            <div class="toggle-group">
              <label class="toggle-switch">
                <input type="checkbox" id="showSubtasks" ${
                  settings.showSubtasks ? "checked" : ""
                }>
                <span class="toggle-slider"></span>
              </label>
              <label for="showSubtasks">하위 작업 표시</label>
            </div>
          </div>
        </div>
        
        <!-- 저장 버튼 -->
        <div class="actions">
          <button type="button" class="primary" onclick="saveSettings()">💾 설정 저장</button>
          <button type="button" class="secondary" onclick="cancel()">취소</button>
        </div>
        
        <script>
          const vscode = acquireVsCodeApi();
          
          // 체크박스 스타일 토글
          document.addEventListener('change', function(e) {
            if (e.target.name === 'allowedProjects') {
              e.target.parentElement.classList.toggle('checked', e.target.checked);
            }
          });
          
          function showMessage(text, isSuccess) {
            const messageEl = document.getElementById('message');
            messageEl.textContent = text;
            messageEl.className = 'message show ' + (isSuccess ? 'success' : 'error');
            setTimeout(() => {
              messageEl.classList.remove('show');
            }, 5000);
          }
          
          function testConnection() {
            const baseUrl = document.getElementById('baseUrl').value.trim();
            const email = document.getElementById('email').value.trim();
            const apiToken = document.getElementById('apiToken').value;
            
            if (!baseUrl || !email || !apiToken) {
              showMessage('URL, 이메일, API 토큰을 모두 입력해주세요.', false);
              return;
            }
            
            vscode.postMessage({
              command: 'testConnection',
              baseUrl: baseUrl,
              email: email,
              apiToken: apiToken
            });
          }
          
          function saveSettings() {
            const allowedProjects = Array.from(
              document.querySelectorAll('input[name="allowedProjects"]:checked')
            ).map(cb => cb.value);
            
            vscode.postMessage({
              command: 'saveSettings',
              baseUrl: document.getElementById('baseUrl').value.trim(),
              email: document.getElementById('email').value.trim(),
              apiToken: document.getElementById('apiToken').value,
              allowedProjects: allowedProjects,
              defaultAssigneeFilter: document.getElementById('defaultAssigneeFilter').value,
              issuesPerPage: parseInt(document.getElementById('issuesPerPage').value) || 50,
              groupByStatus: document.getElementById('groupByStatus').checked,
              showSubtasks: document.getElementById('showSubtasks').checked
            });
          }
          
          function cancel() {
            vscode.postMessage({ command: 'cancel' });
          }
          
          // 메시지 수신
          window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'connectionResult') {
              showMessage(message.message, message.success);
              
              // 연결 성공시 프로젝트 목록 업데이트
              if (message.success && message.projects) {
                const projectsGroup = document.getElementById('projects-group');
                projectsGroup.innerHTML = message.projects.map(p => 
                  '<label class="checkbox-item">' +
                  '<input type="checkbox" name="allowedProjects" value="' + escapeHtml(p.key) + '">' +
                  escapeHtml(p.key) + ' - ' + escapeHtml(p.name) +
                  '</label>'
                ).join('');
              }
            } else if (message.command === 'saveResult') {
              showMessage(message.message, message.success);
            }
          });
          
          function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
          }
        </script>
      </body>
      </html>
    `;
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  public dispose(): void {
    SettingsPanel.currentPanel = undefined;

    this.panel.dispose();

    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
