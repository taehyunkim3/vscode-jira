import * as vscode from "vscode";
import { JiraClient } from "../jira/client";
import { JiraIssue, AgentIssueContext } from "../jira/types";

/**
 * Jira 이슈 상세 정보를 Webview로 표시하는 패널
 */
export class IssueDetailPanel {
  public static currentPanel: IssueDetailPanel | undefined;
  private static readonly viewType = "jiraIssueDetail";

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly jiraClient: JiraClient;
  private currentIssue: JiraIssue | undefined;
  private disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    jiraClient: JiraClient
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.jiraClient = jiraClient;

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      (message) => this.handleMessage(message),
      null,
      this.disposables
    );

    this.panel.webview.html = this.getLoadingHtml();
  }

  /**
   * 패널 생성 또는 기존 패널 재사용
   */
  public static createOrShow(
    extensionUri: vscode.Uri,
    jiraClient: JiraClient
  ): IssueDetailPanel {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    if (IssueDetailPanel.currentPanel) {
      IssueDetailPanel.currentPanel.panel.reveal(column);
      return IssueDetailPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      IssueDetailPanel.viewType,
      "Jira Issue",
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    IssueDetailPanel.currentPanel = new IssueDetailPanel(
      panel,
      extensionUri,
      jiraClient
    );
    return IssueDetailPanel.currentPanel;
  }

  /**
   * 이슈 상세 정보 표시
   */
  public async showIssue(issueKey: string): Promise<void> {
    this.panel.title = `Jira: ${issueKey}`;
    this.panel.webview.html = this.getLoadingHtml();

    try {
      this.currentIssue = await this.jiraClient.getIssue(issueKey);
      const context = this.jiraClient.convertToAgentContext(this.currentIssue);
      this.panel.webview.html = this.getIssueHtml(context);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      this.panel.webview.html = this.getErrorHtml(message);
    }
  }

  /**
   * Webview 메시지 핸들러
   */
  private async handleMessage(message: {
    command: string;
    issueKey?: string;
    comment?: string;
  }): Promise<void> {
    if (message.command === "copyForAgent") {
      if (this.currentIssue) {
        const context = this.jiraClient.convertToAgentContext(
          this.currentIssue
        );
        const formatted = this.jiraClient.formatForAgent(context);
        await vscode.env.clipboard.writeText(formatted);
        vscode.window.showInformationMessage(
          `${this.currentIssue.key} 이슈 내용이 클립보드에 복사되었어요. AI 에이전트에게 붙여넣기 해주세요!`
        );
      }
    } else if (message.command === "sendToAgent") {
      // AI 에이전트에게 직접 전송
      if (this.currentIssue) {
        const context = this.jiraClient.convertToAgentContext(
          this.currentIssue
        );
        const formatted = this.jiraClient.formatForAgent(context);
        const prompt = `다음 Jira 이슈를 분석하고, 필요한 코드 수정을 진행해주세요:\n\n${formatted}`;

        try {
          await vscode.commands.executeCommand("workbench.action.chat.open", {
            query: prompt,
          });
          vscode.window.showInformationMessage(
            `${this.currentIssue.key} 이슈가 AI 채팅에 전송되었어요!`
          );
        } catch {
          await vscode.env.clipboard.writeText(prompt);
          try {
            await vscode.commands.executeCommand("workbench.action.chat.open");
          } catch {
            // 채팅 패널이 없는 경우
          }
          vscode.window.showInformationMessage(
            `${this.currentIssue.key} 이슈가 클립보드에 복사되었어요! AI 채팅에 붙여넣기 해주세요.`
          );
        }
      }
    } else if (message.command === "changeStatus") {
      // 상태 변경
      if (this.currentIssue) {
        try {
          const transitions = await this.jiraClient.getTransitions(
            this.currentIssue.key
          );

          if (transitions.length === 0) {
            vscode.window.showWarningMessage("변경 가능한 상태가 없어요.");
            return;
          }

          const selected = await vscode.window.showQuickPick(
            transitions.map((t) => ({
              label: t.name,
              description: `→ ${t.to.name}`,
              id: t.id,
            })),
            {
              placeHolder: "변경할 상태를 선택하세요",
            }
          );

          if (selected) {
            await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: `${this.currentIssue.key} 상태 변경 중...`,
              },
              async () => {
                await this.jiraClient.transitionIssue(
                  this.currentIssue!.key,
                  selected.id
                );
              }
            );
            vscode.window.showInformationMessage(
              `${this.currentIssue.key} 상태가 "${selected.label}"로 변경되었어요!`
            );
            // 상세페이지 새로고침
            await this.showIssue(this.currentIssue.key);
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : "Unknown error";
          vscode.window.showErrorMessage(`상태 변경 실패: ${msg}`);
        }
      }
    } else if (message.command === "addComment") {
      // 댓글 추가
      if (this.currentIssue) {
        const comment = await vscode.window.showInputBox({
          prompt: "댓글 내용을 입력하세요",
          placeHolder: "댓글...",
          validateInput: (value) => {
            return value.trim() ? null : "댓글 내용을 입력해주세요";
          },
        });

        if (comment) {
          try {
            await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: `${this.currentIssue.key}에 댓글 추가 중...`,
              },
              async () => {
                await this.jiraClient.addComment(
                  this.currentIssue!.key,
                  comment
                );
              }
            );
            vscode.window.showInformationMessage("댓글이 추가되었어요!");
            // 상세페이지 새로고침
            await this.showIssue(this.currentIssue.key);
          } catch (error) {
            const msg =
              error instanceof Error ? error.message : "Unknown error";
            vscode.window.showErrorMessage(`댓글 추가 실패: ${msg}`);
          }
        }
      }
    } else if (message.command === "openInBrowser") {
      if (this.currentIssue) {
        const config = this.jiraClient.getConfig();
        if (config) {
          const url = `${config.baseUrl}/browse/${this.currentIssue.key}`;
          vscode.env.openExternal(vscode.Uri.parse(url));
        }
      }
    } else if (message.command === "refresh") {
      if (this.currentIssue) {
        await this.showIssue(this.currentIssue.key);
      }
    }
  }

  private getLoadingHtml(): string {
    return `
      <!DOCTYPE html>
      <html lang="ko">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          body {
            display: flex;
            justify-content: center;
            align-items: center;
            height: 100vh;
            margin: 0;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
          }
          .loader {
            border: 4px solid var(--vscode-editor-background);
            border-top: 4px solid var(--vscode-button-background);
            border-radius: 50%;
            width: 40px;
            height: 40px;
            animation: spin 1s linear infinite;
          }
          @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        </style>
      </head>
      <body>
        <div class="loader"></div>
      </body>
      </html>
    `;
  }

  private getErrorHtml(errorMessage: string): string {
    return `
      <!DOCTYPE html>
      <html lang="ko">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          body {
            padding: 20px;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
          }
          .error {
            color: var(--vscode-errorForeground);
            background-color: var(--vscode-inputValidation-errorBackground);
            border: 1px solid var(--vscode-inputValidation-errorBorder);
            padding: 16px;
            border-radius: 4px;
          }
        </style>
      </head>
      <body>
        <div class="error">
          <h3>오류가 발생했어요</h3>
          <p>${this.escapeHtml(errorMessage)}</p>
        </div>
      </body>
      </html>
    `;
  }

  private getIssueHtml(context: AgentIssueContext): string {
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
          }
          .header {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            margin-bottom: 20px;
            flex-wrap: wrap;
            gap: 10px;
          }
          .issue-key {
            font-size: 1.5em;
            font-weight: bold;
            color: var(--vscode-textLink-foreground);
          }
          .actions {
            display: flex;
            gap: 8px;
          }
          button {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
          }
          button:hover {
            background-color: var(--vscode-button-hoverBackground);
          }
          button.primary {
            background-color: var(--vscode-button-background);
          }
          button.secondary {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
          }
          .title {
            font-size: 1.3em;
            margin: 10px 0;
          }
          .meta {
            display: flex;
            flex-wrap: wrap;
            gap: 16px;
            margin: 16px 0;
            padding: 12px;
            background-color: var(--vscode-editor-inactiveSelectionBackground);
            border-radius: 4px;
          }
          .meta-item {
            display: flex;
            align-items: center;
            gap: 6px;
          }
          .meta-label {
            color: var(--vscode-descriptionForeground);
            font-size: 12px;
          }
          .meta-value {
            font-weight: 500;
          }
          .badge {
            display: inline-block;
            padding: 2px 8px;
            border-radius: 12px;
            font-size: 12px;
            font-weight: 500;
          }
          .badge.status {
            background-color: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
          }
          .badge.priority-high {
            background-color: #f44336;
            color: white;
          }
          .badge.priority-medium {
            background-color: #ff9800;
            color: white;
          }
          .badge.priority-low {
            background-color: #4caf50;
            color: white;
          }
          .section {
            margin: 24px 0;
          }
          .section-title {
            font-size: 1.1em;
            font-weight: 600;
            margin-bottom: 12px;
            padding-bottom: 8px;
            border-bottom: 1px solid var(--vscode-widget-border);
          }
          .description {
            white-space: pre-wrap;
            background-color: var(--vscode-textBlockQuote-background);
            padding: 16px;
            border-radius: 4px;
            border-left: 4px solid var(--vscode-textBlockQuote-border);
          }
          .labels {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
          }
          .label {
            background-color: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
            padding: 2px 8px;
            border-radius: 12px;
            font-size: 12px;
          }
          .comment {
            background-color: var(--vscode-editor-inactiveSelectionBackground);
            padding: 12px;
            border-radius: 4px;
            margin-bottom: 12px;
          }
          .comment-header {
            font-weight: 500;
            margin-bottom: 8px;
            color: var(--vscode-descriptionForeground);
            font-size: 12px;
          }
          .comment-body {
            white-space: pre-wrap;
          }
          .linked-item {
            padding: 8px 0;
            border-bottom: 1px solid var(--vscode-widget-border);
          }
          .linked-item:last-child {
            border-bottom: none;
          }
          .copy-hint {
            background-color: var(--vscode-inputValidation-infoBackground);
            border: 1px solid var(--vscode-inputValidation-infoBorder);
            padding: 12px;
            border-radius: 4px;
            margin-top: 24px;
          }
          .copy-hint p {
            margin: 0;
          }
        </style>
      </head>
      <body>
        <div class="header">
          <span class="issue-key">${this.escapeHtml(context.issueKey)}</span>
          <div class="actions">
            <button class="secondary" onclick="refresh()">🔄 새로고침</button>
            <button class="secondary" onclick="openInBrowser()">🔗 브라우저에서 열기</button>
            <button class="secondary" onclick="changeStatus()">📊 상태 변경</button>
            <button class="secondary" onclick="addComment()">💬 댓글 추가</button>
            <button class="secondary" onclick="copyForAgent()">📋 복사</button>
            <button class="primary" onclick="sendToAgent()">🚀 AI 에이전트에게 요청</button>
          </div>
        </div>

        <h1 class="title">${this.escapeHtml(context.title)}</h1>

        <div class="meta">
          <div class="meta-item">
            <span class="meta-label">Type:</span>
            <span class="meta-value">${this.escapeHtml(context.type)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Status:</span>
            <span class="badge status">${this.escapeHtml(context.status)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Priority:</span>
            <span class="badge ${this.getPriorityClass(
              context.priority
            )}">${this.escapeHtml(context.priority)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Assignee:</span>
            <span class="meta-value">${this.escapeHtml(context.assignee)}</span>
          </div>
          <div class="meta-item">
            <span class="meta-label">Reporter:</span>
            <span class="meta-value">${this.escapeHtml(context.reporter)}</span>
          </div>
        </div>

        ${
          context.labels.length > 0
            ? `
          <div class="section">
            <div class="section-title">Labels</div>
            <div class="labels">
              ${context.labels
                .map(
                  (label) =>
                    `<span class="label">${this.escapeHtml(label)}</span>`
                )
                .join("")}
            </div>
          </div>
        `
            : ""
        }

        ${
          context.components.length > 0
            ? `
          <div class="section">
            <div class="section-title">Components</div>
            <div class="labels">
              ${context.components
                .map(
                  (comp) =>
                    `<span class="label">${this.escapeHtml(comp)}</span>`
                )
                .join("")}
            </div>
          </div>
        `
            : ""
        }

        <div class="section">
          <div class="section-title">Description</div>
          <div class="description">${
            this.escapeHtml(context.description) || "<em>설명이 없어요</em>"
          }</div>
        </div>

        ${
          context.acceptanceCriteria
            ? `
          <div class="section">
            <div class="section-title">Acceptance Criteria</div>
            <div class="description">${this.escapeHtml(
              context.acceptanceCriteria
            )}</div>
          </div>
        `
            : ""
        }

        ${
          context.subtasks.length > 0
            ? `
          <div class="section">
            <div class="section-title">Subtasks (${
              context.subtasks.length
            })</div>
            ${context.subtasks
              .map(
                (st) => `<div class="linked-item">${this.escapeHtml(st)}</div>`
              )
              .join("")}
          </div>
        `
            : ""
        }

        ${
          context.linkedIssues.length > 0
            ? `
          <div class="section">
            <div class="section-title">Linked Issues (${
              context.linkedIssues.length
            })</div>
            ${context.linkedIssues
              .map(
                (li) => `<div class="linked-item">${this.escapeHtml(li)}</div>`
              )
              .join("")}
          </div>
        `
            : ""
        }

        ${
          context.comments.length > 0
            ? `
          <div class="section">
            <div class="section-title">Comments (${
              context.comments.length
            })</div>
            ${context.comments
              .map(
                (comment) => `
              <div class="comment">
                <div class="comment-body">${this.escapeHtml(comment)}</div>
              </div>
            `
              )
              .join("")}
          </div>
        `
            : ""
        }

        <div class="copy-hint">
          <p>💡 <strong>Tip:</strong> "AI 에이전트용 복사" 버튼을 클릭하면 이 이슈 내용이 AI가 읽기 좋은 형식으로 클립보드에 복사돼요. 
          Cursor의 AI 채팅에 붙여넣기하면 AI가 이슈 내용을 이해하고 코드를 수정해줄 수 있어요!</p>
        </div>

        <script>
          const vscode = acquireVsCodeApi();
          
          function copyForAgent() {
            vscode.postMessage({ command: 'copyForAgent' });
          }
          
          function sendToAgent() {
            vscode.postMessage({ command: 'sendToAgent' });
          }
          
          function changeStatus() {
            vscode.postMessage({ command: 'changeStatus' });
          }
          
          function addComment() {
            vscode.postMessage({ command: 'addComment' });
          }
          
          function openInBrowser() {
            vscode.postMessage({ command: 'openInBrowser' });
          }
          
          function refresh() {
            vscode.postMessage({ command: 'refresh' });
          }
        </script>
      </body>
      </html>
    `;
  }

  private getPriorityClass(priority: string): string {
    const lowerPriority = priority.toLowerCase();
    if (
      lowerPriority.includes("high") ||
      lowerPriority.includes("highest") ||
      lowerPriority.includes("critical")
    ) {
      return "priority-high";
    }
    if (lowerPriority.includes("medium") || lowerPriority.includes("normal")) {
      return "priority-medium";
    }
    return "priority-low";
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
    IssueDetailPanel.currentPanel = undefined;

    this.panel.dispose();

    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
