import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { exec } from "child_process";
import { promisify } from "util";
import { JiraClient } from "../jira/client";
import { JiraIssue, AgentIssueContext } from "../jira/types";

const execAsync = promisify(exec);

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
      const context = await this.jiraClient.convertToAgentContext(
        this.currentIssue
      );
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
    url?: string;
    attachments?: { id: string; url: string; mimeType: string }[];
    targetIssueKey?: string;
  }): Promise<void> {
    if (message.command === "sendToAgent") {
      // AI 에이전트에게 전송 (기존 커맨드 재사용)
      if (this.currentIssue) {
        await vscode.commands.executeCommand("jira.sendToAgent", {
          issue: this.currentIssue,
        });
      }
    } else if (message.command === "copyForAgent") {
      // AI 에이전트용 복사 (기존 커맨드 재사용)
      if (this.currentIssue) {
        await vscode.commands.executeCommand("jira.copyIssueForAgent", {
          issue: this.currentIssue,
        });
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
    } else if (message.command === "openAttachment") {
      // 첨부파일 열기
      if (message.url) {
        vscode.env.openExternal(vscode.Uri.parse(message.url));
      }
    } else if (message.command === "loadImages") {
      // 이미지 비동기 로딩
      if (message.attachments) {
        for (const att of message.attachments) {
          // mimeType이 없거나 image/로 시작하면 이미지로 처리
          const mimeType = att.mimeType || "image/png";
          if (mimeType.startsWith("image/") || !att.mimeType) {
            this.jiraClient
              .downloadAttachment(att.url)
              .then((base64) => {
                this.panel.webview.postMessage({
                  command: "updateImage",
                  url: att.url,
                  id: att.id,
                  src: `data:${mimeType};base64,${base64}`,
                });
              })
              .catch((e) => {
                console.error(`Failed to load image ${att.url}:`, e);
              });
          }
        }
      }
    } else if (message.command === "refresh") {
      if (this.currentIssue) {
        await this.showIssue(this.currentIssue.key);
      }
    } else if (message.command === "navigateToIssue") {
      // 연관된 이슈로 이동
      if (message.targetIssueKey) {
        await this.showIssue(message.targetIssueKey);
      }
    } else if (message.command === "editIssue") {
      // 이슈 수정
      if (this.currentIssue) {
        await vscode.commands.executeCommand("jira.editIssue", {
          issue: this.currentIssue,
        });
      }
    } else if (message.command === "addIssueLink") {
      // 이슈 연결 추가
      if (this.currentIssue) {
        await vscode.commands.executeCommand("jira.addIssueLink", {
          issue: this.currentIssue,
        });
      }
    } else if (message.command === "copySingleImage") {
      // 단일 이미지를 파일로 클립보드에 복사
      if (message.url) {
        try {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: "이미지를 클립보드에 복사 중...",
            },
            async () => {
              const base64 = await this.jiraClient.downloadAttachment(
                message.url!
              );

              const tempDir = path.join(os.tmpdir(), "jira-images");
              if (!fs.existsSync(tempDir)) {
                fs.mkdirSync(tempDir, { recursive: true });
              }

              const ext = this.getExtensionFromUrl(message.url!);
              const filename = `jira_image_${Date.now()}${ext}`;
              const filePath = path.join(tempDir, filename);

              // base64를 파일로 저장
              fs.writeFileSync(filePath, Buffer.from(base64, "base64"));

              // macOS: osascript로 파일을 클립보드에 복사
              await this.copyFileToClipboard(filePath);

              vscode.window.showInformationMessage(
                "이미지가 클립보드에 복사되었어요! 붙여넣기 해주세요."
              );
            }
          );
        } catch (error) {
          const msg = error instanceof Error ? error.message : "Unknown error";
          vscode.window.showErrorMessage(`이미지 복사 실패: ${msg}`);
        }
      }
    }
  }

  /**
   * URL에서 MIME 타입 추측
   */
  private getMimeTypeFromUrl(url: string): string {
    const lowerUrl = url.toLowerCase();
    if (lowerUrl.includes(".png")) return "image/png";
    if (lowerUrl.includes(".gif")) return "image/gif";
    if (lowerUrl.includes(".webp")) return "image/webp";
    if (lowerUrl.includes(".svg")) return "image/svg+xml";
    if (lowerUrl.includes(".bmp")) return "image/bmp";
    // 기본값은 JPEG
    return "image/jpeg";
  }

  /**
   * URL에서 파일 확장자 추출
   */
  private getExtensionFromUrl(url: string): string {
    const lowerUrl = url.toLowerCase();
    if (lowerUrl.includes(".png")) return ".png";
    if (lowerUrl.includes(".gif")) return ".gif";
    if (lowerUrl.includes(".webp")) return ".webp";
    if (lowerUrl.includes(".svg")) return ".svg";
    if (lowerUrl.includes(".bmp")) return ".bmp";
    if (lowerUrl.includes(".jpeg")) return ".jpeg";
    // 기본값은 .jpg
    return ".jpg";
  }

  /**
   * 파일을 클립보드에 복사 (macOS)
   */
  private async copyFileToClipboard(filePath: string): Promise<void> {
    if (process.platform === "darwin") {
      // macOS: osascript를 사용하여 이미지 파일을 클립보드에 복사
      const script = `
        set theFile to POSIX file "${filePath}"
        set theImage to read theFile as «class PNGf»
        set the clipboard to theImage
      `;
      try {
        await execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`);
      } catch {
        // PNG 실패 시 JPEG로 시도
        const jpegScript = `
          set theFile to POSIX file "${filePath}"
          set theImage to read theFile as JPEG picture
          set the clipboard to theImage
        `;
        try {
          await execAsync(
            `osascript -e '${jpegScript.replace(/'/g, "'\\''")}'`
          );
        } catch {
          // 이미지로 복사 실패 시 파일로 복사
          const fileScript = `
            tell application "Finder"
              set the clipboard to (POSIX file "${filePath}" as alias)
            end tell
          `;
          await execAsync(
            `osascript -e '${fileScript.replace(/'/g, "'\\''")}'`
          );
        }
      }
    } else if (process.platform === "win32") {
      // Windows: PowerShell을 사용
      const script = `
        Add-Type -AssemblyName System.Windows.Forms;
        $files = New-Object System.Collections.Specialized.StringCollection;
        $files.Add("${filePath}");
        [System.Windows.Forms.Clipboard]::SetFileDropList($files)
      `;
      await execAsync(`powershell -command "${script.replace(/"/g, '"')}"`);
    } else {
      // Linux: xclip 사용
      await execAsync(
        `xclip -selection clipboard -t image/png -i "${filePath}"`
      );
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
            padding: 8px 12px;
            border-bottom: 1px solid var(--vscode-widget-border);
            display: flex;
            align-items: center;
            gap: 8px;
          }
          .linked-item:last-child {
            border-bottom: none;
          }
          .linked-item:hover {
            background-color: var(--vscode-list-hoverBackground);
          }
          .linked-issue-key {
            color: var(--vscode-textLink-foreground);
            cursor: pointer;
            font-weight: 500;
          }
          .linked-issue-key:hover {
            text-decoration: underline;
          }
          .linked-issue-type {
            color: var(--vscode-descriptionForeground);
            font-size: 12px;
          }
          .linked-issue-summary {
            flex: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .linked-issue-status {
            font-size: 11px;
            padding: 2px 6px;
            border-radius: 10px;
            background-color: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
          }
          .section-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
          }
          .section-header button {
            padding: 4px 8px;
            font-size: 12px;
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
          .attachments-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
            gap: 12px;
            margin-top: 12px;
          }
          .attachment-item {
            border: 1px solid var(--vscode-widget-border);
            border-radius: 4px;
            overflow: hidden;
            background-color: var(--vscode-editor-background);
            transition: transform 0.2s;
          }
          .attachment-item:hover {
            transform: translateY(-2px);
            box-shadow: 0 4px 8px rgba(0,0,0,0.1);
          }
          .attachment-thumbnail {
            width: 100%;
            height: 120px;
            object-fit: cover;
            background-color: var(--vscode-editor-inactiveSelectionBackground);
            cursor: pointer;
          }
          .attachment-info {
            padding: 8px;
            font-size: 11px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          .attachment-link {
            color: var(--vscode-textLink-foreground);
            text-decoration: none;
          }
          .attachment-link:hover {
            text-decoration: underline;
          }
          .lightbox {
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.9);
            z-index: 1000;
            justify-content: center;
            align-items: center;
            flex-direction: column;
            cursor: zoom-out;
          }
          .lightbox-container {
            position: relative;
            max-width: 90%;
            max-height: 80%;
            overflow: auto;
          }
          .lightbox img {
            max-width: 100%;
            max-height: 100%;
            border-radius: 4px;
            box-shadow: 0 0 20px rgba(0,0,0,0.5);
            cursor: grab;
            transition: transform 0.2s ease;
          }
          .lightbox img.zoomed {
            max-width: none;
            max-height: none;
            cursor: move;
          }
          .lightbox-controls {
            display: flex;
            gap: 12px;
            margin-top: 16px;
            z-index: 1001;
          }
          .lightbox-controls button {
            background: rgba(255,255,255,0.2);
            color: white;
            border: 1px solid rgba(255,255,255,0.3);
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 14px;
          }
          .lightbox-controls button:hover {
            background: rgba(255,255,255,0.3);
          }
          .context-menu {
            display: none;
            position: fixed;
            background: var(--vscode-menu-background);
            border: 1px solid var(--vscode-menu-border);
            border-radius: 4px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            z-index: 2000;
            min-width: 150px;
            overflow: hidden;
          }
          .context-menu-item {
            padding: 8px 16px;
            cursor: pointer;
            font-size: 13px;
            color: var(--vscode-menu-foreground);
          }
          .context-menu-item:hover {
            background: var(--vscode-menu-selectionBackground);
            color: var(--vscode-menu-selectionForeground);
          }
          .copy-all-images-btn {
            background-color: var(--vscode-button-secondaryBackground) !important;
            color: var(--vscode-button-secondaryForeground) !important;
          }
          .image-overlay {
            position: absolute;
            top: 4px;
            right: 4px;
            background: rgba(0,0,0,0.6);
            border-radius: 4px;
            padding: 4px;
            display: none;
          }
          .attachment-item:hover .image-overlay {
            display: flex;
            gap: 4px;
          }
          .image-overlay button {
            padding: 4px 8px;
            font-size: 11px;
            background: rgba(255,255,255,0.2);
            border: none;
            color: white;
            border-radius: 2px;
            cursor: pointer;
          }
          .image-overlay button:hover {
            background: rgba(255,255,255,0.4);
          }
          .attachment-item {
            position: relative;
          }
        </style>
      </head>
      <body>
        <div class="header">
          <span class="issue-key">${this.escapeHtml(context.issueKey)}</span>
          <div class="actions">
            <button class="secondary" onclick="refresh()">🔄 새로고침</button>
            <button class="secondary" onclick="openInBrowser()">🔗 브라우저</button>
            <button class="secondary" onclick="editIssue()">✏️ 수정</button>
            <button class="secondary" onclick="changeStatus()">📊 상태</button>
            <button class="secondary" onclick="addIssueLink()">🔗 연결</button>
            <button class="secondary" onclick="addComment()">💬 댓글</button>
            <button class="secondary" onclick="copyForAgent()">📋 복사</button>
            <button class="primary" onclick="sendToAgent()">🚀 AI 전송</button>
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
          ${(() => {
            // renderedFields.description (HTML)이 있으면 사용, 없으면 plain text 사용
            if (context.descriptionHtml) {
              // Jira base URL 추출 (예: https://your-domain.atlassian.net)
              const baseUrl = context.issueUrl.replace(/\/browse\/.*$/, "");
              const imageUrls: string[] = [];
              const processedHtml = context.descriptionHtml.replace(
                /<img([^>]*?)src=["']([^"']+)["']([^>]*)>/gi,
                (match: string, before: string, src: string, after: string) => {
                  let fullSrc = src;

                  // 상대 경로인 경우 base URL 붙이기
                  if (src.startsWith("/")) {
                    fullSrc = baseUrl + src;
                  } else if (!src.startsWith("http")) {
                    // 상대 경로도 아니고 http도 아니면 무시
                    return match;
                  }

                  imageUrls.push(fullSrc);
                  return `<img${before}src="https://file-icons.js.org/icons/default.svg" data-url="${this.escapeHtml(
                    fullSrc
                  )}" class="lazy-image content-image" style="max-width:100%; cursor:pointer;" onclick="showImagePreview(this.src)"${after}>`;
                }
              );
              return `<div class="description">${processedHtml}</div>`;
            } else {
              // fallback: plain text description
              const escaped =
                this.escapeHtml(context.description) ||
                "<em>설명이 없어요</em>";
              return `<div class="description">${escaped}</div>`;
            }
          })()}
        </div>

        ${
          context.attachments && context.attachments.length > 0
            ? `
          <div class="section">
            <div class="section-title">Attachments (${
              context.attachments.length
            })</div>
            <div class="attachments-grid">
              ${context.attachments
                .map((att) => {
                  const isImage = att.mimeType.startsWith("image/");
                  return `
                  <div class="attachment-item" ${
                    isImage
                      ? `oncontextmenu="showImageContextMenu(event, '${att.url}')"`
                      : ""
                  }>
                    ${
                      isImage
                        ? `<img src="https://file-icons.js.org/icons/default.svg" data-url="${
                            att.url
                          }" class="attachment-thumbnail lazy-image" alt="${this.escapeHtml(
                            att.filename
                          )}" onclick="showImagePreview(this.src, '${
                            att.url
                          }')">
                          <div class="image-overlay">
                            <button onclick="event.stopPropagation(); copyImage('${
                              att.url
                            }')" title="이미지 복사">📋</button>
                            <button onclick="event.stopPropagation(); showImagePreview(this.parentElement.previousElementSibling.src, '${
                              att.url
                            }')" title="확대">🔍</button>
                          </div>`
                        : `<div class="attachment-thumbnail" style="display:flex;align-items:center;justify-content:center;font-size:24px;background:var(--vscode-editor-inactiveSelectionBackground);cursor:pointer;" onclick="openAttachment('${att.url}')">📄</div>`
                    }
                    <div class="attachment-info">
                      <a href="#" onclick="openAttachment('${
                        att.url
                      }')" class="attachment-link" title="${this.escapeHtml(
                    att.filename
                  )}">${this.escapeHtml(att.filename)}</a>
                    </div>
                  </div>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
            : ""
        }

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
          context.subtasksData && context.subtasksData.length > 0
            ? `
          <div class="section">
            <div class="section-title">Subtasks (${
              context.subtasksData.length
            })</div>
            ${context.subtasksData
              .map(
                (st) => `
                <div class="linked-item">
                  <span class="linked-issue-key" onclick="navigateToIssue('${this.escapeHtml(
                    st.key
                  )}')">${this.escapeHtml(st.key)}</span>
                  <span class="linked-issue-summary">${this.escapeHtml(
                    st.summary
                  )}</span>
                  <span class="linked-issue-status">${this.escapeHtml(
                    st.status
                  )}</span>
                </div>
              `
              )
              .join("")}
          </div>
        `
            : ""
        }

        <div class="section">
          <div class="section-header">
            <div class="section-title">Linked Issues (${
              context.linkedIssuesData?.length || 0
            })</div>
            <button class="secondary" onclick="addIssueLink()">+ 연결 추가</button>
          </div>
          ${
            context.linkedIssuesData && context.linkedIssuesData.length > 0
              ? context.linkedIssuesData
                  .map(
                    (li) => `
                <div class="linked-item">
                  <span class="linked-issue-type">${this.escapeHtml(
                    li.linkType
                  )}</span>
                  <span class="linked-issue-key" onclick="navigateToIssue('${this.escapeHtml(
                    li.issueKey
                  )}')">${this.escapeHtml(li.issueKey)}</span>
                  <span class="linked-issue-summary">${this.escapeHtml(
                    li.summary
                  )}</span>
                  <span class="linked-issue-status">${this.escapeHtml(
                    li.status
                  )}</span>
                </div>
              `
                  )
                  .join("")
              : `<p style="color: var(--vscode-descriptionForeground); font-style: italic;">연결된 이슈가 없어요</p>`
          }
        </div>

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

        <!-- Context Menu -->
        <div id="context-menu" class="context-menu">
          <div class="context-menu-item" onclick="copySelectedImage()">📋 이미지 복사</div>
          <div class="context-menu-item" onclick="openSelectedImage()">🔗 브라우저에서 열기</div>
        </div>

        <script>
          const vscode = acquireVsCodeApi();
          let currentZoom = 1;
          let currentImageUrl = null;
          let selectedImageUrl = null;
          let _attachments = [];
          
          function copyForAgent() {
            vscode.postMessage({ command: 'copyForAgent' });
          }
          
          function sendToAgent() {
            vscode.postMessage({ command: 'sendToAgent' });
          }
          
          function changeStatus() {
            vscode.postMessage({ command: 'changeStatus' });
          }

          function openAttachment(url) {
            vscode.postMessage({ command: 'openAttachment', url });
          }

          function addComment() {
            vscode.postMessage({ command: 'addComment' });
          }
          
          function refresh() {
            vscode.postMessage({ command: 'refresh' });
          }

          function openInBrowser() {
            vscode.postMessage({ command: 'openInBrowser' });
          }

          function editIssue() {
            vscode.postMessage({ command: 'editIssue' });
          }

          function addIssueLink() {
            vscode.postMessage({ command: 'addIssueLink' });
          }

          function navigateToIssue(issueKey) {
            vscode.postMessage({ command: 'navigateToIssue', targetIssueKey: issueKey });
          }

          // 이미지 복사 기능
          function copyImage(url) {
            vscode.postMessage({ command: 'copySingleImage', url: url });
          }

          function copySelectedImage() {
            if (selectedImageUrl) {
              copyImage(selectedImageUrl);
            }
            hideContextMenu();
          }

          function openSelectedImage() {
            if (selectedImageUrl) {
              vscode.postMessage({ command: 'openAttachment', url: selectedImageUrl });
            }
            hideContextMenu();
          }



          // 컨텍스트 메뉴 표시
          function showImageContextMenu(event, url) {
            event.preventDefault();
            event.stopPropagation();
            
            selectedImageUrl = url;
            const menu = document.getElementById('context-menu');
            menu.style.display = 'block';
            menu.style.left = event.pageX + 'px';
            menu.style.top = event.pageY + 'px';
          }

          function hideContextMenu() {
            document.getElementById('context-menu').style.display = 'none';
            selectedImageUrl = null;
          }

          // 문서 클릭 시 컨텍스트 메뉴 숨기기
          document.addEventListener('click', function(e) {
            if (!e.target.closest('#context-menu')) {
              hideContextMenu();
            }
          });

          // 이미지 미리보기 (확대 기능 포함)
          function showImagePreview(src, originalUrl) {
            if (!src || src.includes('file-icons.js.org')) return;
            
            currentImageUrl = originalUrl || src;
            currentZoom = 1;
            
            const lightbox = document.getElementById('lightbox');
            const img = document.getElementById('lightbox-img');
            img.src = src;
            img.style.transform = 'scale(1)';
            img.classList.remove('zoomed');
            lightbox.style.display = 'flex';
          }

          function hideLightbox() {
            document.getElementById('lightbox').style.display = 'none';
            currentZoom = 1;
            currentImageUrl = null;
          }

          function zoomIn() {
            currentZoom = Math.min(currentZoom + 0.5, 5);
            applyZoom();
          }

          function zoomOut() {
            currentZoom = Math.max(currentZoom - 0.5, 0.5);
            applyZoom();
          }

          function resetZoom() {
            currentZoom = 1;
            applyZoom();
          }

          function applyZoom() {
            const img = document.getElementById('lightbox-img');
            img.style.transform = 'scale(' + currentZoom + ')';
            if (currentZoom > 1) {
              img.classList.add('zoomed');
            } else {
              img.classList.remove('zoomed');
            }
          }

          function copyLightboxImage() {
            if (currentImageUrl) {
              copyImage(currentImageUrl);
            }
          }

          // 마우스 휠로 확대/축소 (DOM 로드 후 실행)
          document.addEventListener('DOMContentLoaded', function() {
            const lightbox = document.getElementById('lightbox');
            if (lightbox) {
              lightbox.addEventListener('wheel', function(e) {
                e.preventDefault();
                if (e.deltaY < 0) {
                  zoomIn();
                } else {
                  zoomOut();
                }
              });
            }
          });

          // 이미지 업데이트 메시지 리스너
          window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'updateImage') {
              // 1. URL 일치 이미지 업데이트 (첨부파일 영역)
              // CSS.escape 처리 없이 안전하게 찾기 위해 속성 선택자 대신 순회 사용 권장되나 편의상 선택자 사용
              // URL에 따옴표가 포함될 경우 문제될 수 있으므로 주의
              try {
                const imgs = document.querySelectorAll(\`img[data-url="\${message.url}"]\`);
                imgs.forEach(img => {
                  img.src = message.src;
                });
              } catch (e) {
                console.error('Error selecting images by URL', e);
              }

              // 2. ID 일치 이미지 업데이트 (본문 영역)
              let targetIds = new Set();
              if (message.id) targetIds.add(message.id);

              // URL로 ID 및 Filename 매칭
              const att = _attachments.find(a => a.url === message.url);
              if (att) {
                if (att.id) targetIds.add(att.id);
                if (att.filename) {
                  try {
                    const filenameImgs = document.querySelectorAll(\`img[data-filename="\${att.filename}"]\`);
                    filenameImgs.forEach(img => {
                      img.src = message.src;
                    });
                  } catch (e) {
                    console.error('Error selecting images by filename', e);
                  }
                }
              }

              targetIds.forEach(id => {
                const mediaImgs = document.querySelectorAll(\`img[data-media-id="\${id}"]\`);
                mediaImgs.forEach(img => {
                  img.src = message.src;
                });
              });

              if (att && att.filename) {
                const filenameImgs = document.querySelectorAll(\`img[data-filename="\${att.filename}"]\`);
                filenameImgs.forEach(img => {
                  img.src = message.src;
                });
              }
            }
          });

          // 초기화 및 이미지 로딩 요청
          (function() {
            try {
              _attachments = ${JSON.stringify(context.attachments || [])};
              
              // 1. Attachments 섹션 이미지
              const attachmentImages = _attachments.filter(a => a.mimeType.startsWith('image/'));
              
              // 2. Description 내 data-url 이미지 (renderedFields에서 온 이미지들)
              const descriptionImgs = document.querySelectorAll('.description img[data-url]');
              const descriptionImageUrls = [];
              descriptionImgs.forEach(img => {
                const url = img.getAttribute('data-url');
                if (url && !descriptionImageUrls.find(u => u.url === url)) {
                  descriptionImageUrls.push({ url: url, mimeType: 'image/png' });
                }
              });
              
              // 모든 이미지 로드 요청
              const allImages = [
                ...attachmentImages.map(img => ({ id: img.id, url: img.url, mimeType: img.mimeType })),
                ...descriptionImageUrls
              ];
              
              if (allImages.length > 0) {
                vscode.postMessage({ 
                  command: 'loadImages', 
                  attachments: allImages
                });
              }
            } catch (e) {
              console.error('Failed to initialize images', e);
            }
          })();
        </script>
        <div id="lightbox" class="lightbox" onclick="hideLightbox()">
          <div class="lightbox-container" onclick="event.stopPropagation()">
            <img id="lightbox-img" src="">
          </div>
          <div class="lightbox-controls" onclick="event.stopPropagation()">
            <button onclick="zoomOut()">➖ 축소</button>
            <button onclick="resetZoom()">100%</button>
            <button onclick="zoomIn()">➕ 확대</button>
            <button onclick="copyLightboxImage()">📋 복사</button>
            <button onclick="hideLightbox()">✕ 닫기</button>
          </div>
        </div>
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
