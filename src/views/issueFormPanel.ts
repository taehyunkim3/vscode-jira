import * as vscode from "vscode";
import { JiraClient } from "../jira/client";
import { JiraIssue } from "../jira/types";

/**
 * 이슈 생성/수정을 위한 폼 패널
 */
export class IssueFormPanel {
  public static currentPanel: IssueFormPanel | undefined;
  private static readonly viewType = "jiraIssueForm";

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly jiraClient: JiraClient;
  private readonly mode: "create" | "edit";
  private currentIssue: JiraIssue | undefined;
  private disposables: vscode.Disposable[] = [];
  private onRefreshCallback: (() => void) | undefined;

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    jiraClient: JiraClient,
    mode: "create" | "edit",
    onRefresh?: () => void
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.jiraClient = jiraClient;
    this.mode = mode;
    this.onRefreshCallback = onRefresh;

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      (message) => this.handleMessage(message),
      null,
      this.disposables
    );
  }

  /**
   * 생성 폼 표시
   */
  public static async showCreateForm(
    extensionUri: vscode.Uri,
    jiraClient: JiraClient,
    defaultProjectKey?: string,
    onRefresh?: () => void
  ): Promise<IssueFormPanel> {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    // 기존 패널이 있으면 닫기
    if (IssueFormPanel.currentPanel) {
      IssueFormPanel.currentPanel.dispose();
    }

    const panel = vscode.window.createWebviewPanel(
      IssueFormPanel.viewType,
      "새 이슈 생성",
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    IssueFormPanel.currentPanel = new IssueFormPanel(
      panel,
      extensionUri,
      jiraClient,
      "create",
      onRefresh
    );

    await IssueFormPanel.currentPanel.showCreateForm(defaultProjectKey);
    return IssueFormPanel.currentPanel;
  }

  /**
   * 수정 폼 표시
   */
  public static async showEditForm(
    extensionUri: vscode.Uri,
    jiraClient: JiraClient,
    issueKey: string,
    onRefresh?: () => void
  ): Promise<IssueFormPanel> {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    // 기존 패널이 있으면 닫기
    if (IssueFormPanel.currentPanel) {
      IssueFormPanel.currentPanel.dispose();
    }

    const panel = vscode.window.createWebviewPanel(
      IssueFormPanel.viewType,
      `이슈 수정: ${issueKey}`,
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
      }
    );

    IssueFormPanel.currentPanel = new IssueFormPanel(
      panel,
      extensionUri,
      jiraClient,
      "edit",
      onRefresh
    );

    await IssueFormPanel.currentPanel.showEditForm(issueKey);
    return IssueFormPanel.currentPanel;
  }

  private async showCreateForm(defaultProjectKey?: string): Promise<void> {
    this.panel.webview.html = this.getLoadingHtml();

    try {
      // 프로젝트 목록 가져오기
      let projects = await this.jiraClient.getProjects();

      // 허용된 프로젝트만 필터링
      const config = vscode.workspace.getConfiguration("jira");
      const allowedProjects = config.get<string[]>("allowedProjects", []);
      if (allowedProjects.length > 0) {
        projects = projects.filter((p) => allowedProjects.includes(p.key));
      }

      if (projects.length === 0) {
        this.panel.webview.html = this.getErrorHtml(
          "이슈를 생성할 수 있는 프로젝트가 없어요. 설정에서 프로젝트를 선택해주세요."
        );
        return;
      }

      // 기본 프로젝트의 이슈 타입 가져오기
      let issueTypes: { id: string; name: string; subtask: boolean }[] = [];
      let users: { accountId: string; displayName: string }[] = [];
      let labels: string[] = [];

      const selectedProject = defaultProjectKey || projects[0]?.key;
      if (selectedProject) {
        issueTypes = await this.jiraClient.getIssueTypes(selectedProject);
        users = await this.jiraClient.getProjectUsers(selectedProject);
        labels = await this.jiraClient.getLabels(selectedProject);
      }

      this.panel.webview.html = this.getCreateFormHtml(
        projects,
        issueTypes.filter((t) => !t.subtask),
        users,
        labels,
        selectedProject
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      this.panel.webview.html = this.getErrorHtml(message);
    }
  }

  private async showEditForm(issueKey: string): Promise<void> {
    this.panel.webview.html = this.getLoadingHtml();

    try {
      // 이슈 정보 가져오기
      this.currentIssue = await this.jiraClient.getIssue(issueKey);

      // 프로젝트 정보 가져오기
      const projectKey = this.currentIssue.fields.project.key;
      const users = await this.jiraClient.getProjectUsers(projectKey);
      const allLabels = await this.jiraClient.getLabels(projectKey);

      // 연결 가능한 이슈 타입 가져오기
      const linkTypes = await this.jiraClient.getIssueLinkTypes();

      this.panel.webview.html = this.getEditFormHtml(
        this.currentIssue,
        users,
        allLabels,
        linkTypes
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      this.panel.webview.html = this.getErrorHtml(message);
    }
  }

  // 임시 저장된 이미지들 (base64)
  private pendingImages: Map<string, { data: string; mimeType: string }> =
    new Map();

  private async handleMessage(message: {
    command: string;
    projectKey?: string;
    summary?: string;
    description?: string;
    descriptionHtml?: string;
    issueTypeId?: string;
    assigneeAccountId?: string;
    labels?: string[];
    linkTypeId?: string;
    linkDirection?: string;
    targetIssueKey?: string;
    imageId?: string;
    imageData?: string;
    imageMimeType?: string;
  }): Promise<void> {
    if (message.command === "loadProjectData") {
      // 프로젝트 변경 시 이슈 타입, 사용자, 레이블 다시 로드
      if (message.projectKey) {
        try {
          const issueTypes = await this.jiraClient.getIssueTypes(
            message.projectKey
          );
          const users = await this.jiraClient.getProjectUsers(
            message.projectKey
          );
          const labels = await this.jiraClient.getLabels(message.projectKey);

          this.panel.webview.postMessage({
            command: "updateProjectData",
            issueTypes: issueTypes.filter((t) => !t.subtask),
            users,
            labels,
          });
        } catch (error) {
          console.error("Failed to load project data:", error);
        }
      }
    } else if (message.command === "storeImage") {
      // 이미지 임시 저장
      if (message.imageId && message.imageData && message.imageMimeType) {
        this.pendingImages.set(message.imageId, {
          data: message.imageData,
          mimeType: message.imageMimeType,
        });
      }
    } else if (message.command === "createIssue") {
      // 이슈 생성
      try {
        const newIssue = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "이슈를 생성하는 중...",
          },
          async () => {
            // 먼저 이슈 생성
            const issue = await this.jiraClient.createIssue({
              projectKey: message.projectKey!,
              summary: message.summary!,
              description: message.description,
              issueTypeId: message.issueTypeId!,
              assigneeAccountId: message.assigneeAccountId || undefined,
              labels:
                message.labels && message.labels.length > 0
                  ? message.labels
                  : undefined,
            });

            // 이미지가 있으면 업로드
            if (this.pendingImages.size > 0) {
              for (const [imageId, imageInfo] of this.pendingImages) {
                try {
                  const buffer = Buffer.from(imageInfo.data, "base64");
                  const ext = imageInfo.mimeType.split("/")[1] || "png";
                  const filename = `image_${imageId}.${ext}`;
                  await this.jiraClient.addAttachment(
                    issue.key,
                    buffer,
                    filename
                  );
                } catch (e) {
                  console.error(`Failed to upload image ${imageId}:`, e);
                }
              }
            }

            return issue;
          }
        );

        this.pendingImages.clear();

        vscode.window
          .showInformationMessage(
            `이슈 ${newIssue.key}가 생성되었어요!`,
            "상세 보기"
          )
          .then((action) => {
            if (action === "상세 보기") {
              vscode.commands.executeCommand(
                "jira.showIssueDetail",
                newIssue.key
              );
            }
          });

        this.onRefreshCallback?.();
        this.dispose();
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        this.panel.webview.postMessage({
          command: "error",
          message: `이슈 생성 실패: ${msg}`,
        });
      }
    } else if (message.command === "updateIssue") {
      // 이슈 수정
      if (!this.currentIssue) {
        return;
      }

      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "이슈를 수정하는 중...",
          },
          async () => {
            // 이슈 업데이트
            await this.jiraClient.updateIssue(this.currentIssue!.key, {
              summary: message.summary,
              description: message.description,
              assigneeAccountId: message.assigneeAccountId || null,
              labels: message.labels,
            });

            // 새 이미지가 있으면 업로드
            if (this.pendingImages.size > 0) {
              for (const [imageId, imageInfo] of this.pendingImages) {
                try {
                  const buffer = Buffer.from(imageInfo.data, "base64");
                  const ext = imageInfo.mimeType.split("/")[1] || "png";
                  const filename = `image_${imageId}.${ext}`;
                  await this.jiraClient.addAttachment(
                    this.currentIssue!.key,
                    buffer,
                    filename
                  );
                } catch (e) {
                  console.error(`Failed to upload image ${imageId}:`, e);
                }
              }
            }
          }
        );

        this.pendingImages.clear();

        vscode.window.showInformationMessage(
          `${this.currentIssue.key} 이슈가 수정되었어요!`
        );

        this.onRefreshCallback?.();
        this.dispose();

        // 상세 페이지 새로고침
        vscode.commands.executeCommand(
          "jira.showIssueDetail",
          this.currentIssue.key
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        this.panel.webview.postMessage({
          command: "error",
          message: `이슈 수정 실패: ${msg}`,
        });
      }
    } else if (message.command === "addIssueLink") {
      // 이슈 연결 추가
      if (
        !this.currentIssue ||
        !message.linkTypeId ||
        !message.targetIssueKey
      ) {
        return;
      }

      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "이슈를 연결하는 중...",
          },
          async () => {
            if (message.linkDirection === "outward") {
              await this.jiraClient.addIssueLink({
                linkTypeId: message.linkTypeId!,
                outwardIssueKey: this.currentIssue!.key,
                inwardIssueKey: message.targetIssueKey!.toUpperCase(),
              });
            } else {
              await this.jiraClient.addIssueLink({
                linkTypeId: message.linkTypeId!,
                inwardIssueKey: this.currentIssue!.key,
                outwardIssueKey: message.targetIssueKey!.toUpperCase(),
              });
            }
          }
        );

        vscode.window.showInformationMessage(
          `${
            this.currentIssue.key
          }와 ${message.targetIssueKey.toUpperCase()}가 연결되었어요!`
        );

        // 폼 새로고침
        await this.showEditForm(this.currentIssue.key);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        this.panel.webview.postMessage({
          command: "error",
          message: `이슈 연결 실패: ${msg}`,
        });
      }
    } else if (message.command === "cancel") {
      this.dispose();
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

  private getFormStyles(): string {
    return `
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
        margin-bottom: 24px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--vscode-widget-border);
      }
      .form-group {
        margin-bottom: 20px;
      }
      label {
        display: block;
        margin-bottom: 6px;
        font-weight: 500;
        color: var(--vscode-foreground);
      }
      label .required {
        color: var(--vscode-errorForeground);
      }
      input[type="text"],
      textarea,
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
      input[type="text"]:focus,
      textarea:focus,
      select:focus {
        outline: none;
        border-color: var(--vscode-focusBorder);
      }
      textarea {
        min-height: 150px;
        resize: vertical;
      }
      .checkbox-group {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        max-height: 150px;
        overflow-y: auto;
        padding: 8px;
        background-color: var(--vscode-input-background);
        border: 1px solid var(--vscode-input-border);
        border-radius: 4px;
      }
      .checkbox-item {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px 8px;
        background-color: var(--vscode-badge-background);
        border-radius: 12px;
        font-size: 12px;
        cursor: pointer;
      }
      .checkbox-item:hover {
        opacity: 0.8;
      }
      .checkbox-item input {
        margin: 0;
      }
      .checkbox-item.checked {
        background-color: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
      }
      .actions {
        display: flex;
        gap: 12px;
        margin-top: 24px;
        padding-top: 16px;
        border-top: 1px solid var(--vscode-widget-border);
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
      .error-message {
        color: var(--vscode-errorForeground);
        background-color: var(--vscode-inputValidation-errorBackground);
        border: 1px solid var(--vscode-inputValidation-errorBorder);
        padding: 12px;
        border-radius: 4px;
        margin-bottom: 16px;
        display: none;
      }
      .error-message.show {
        display: block;
      }
      .section {
        margin-top: 24px;
        padding-top: 16px;
        border-top: 1px solid var(--vscode-widget-border);
      }
      .section-title {
        font-size: 1.1em;
        font-weight: 600;
        margin-bottom: 12px;
      }
      .linked-item {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        background-color: var(--vscode-editor-inactiveSelectionBackground);
        border-radius: 4px;
        margin-bottom: 8px;
      }
      .linked-item-type {
        color: var(--vscode-descriptionForeground);
        font-size: 12px;
      }
      .linked-item-key {
        font-weight: 500;
        color: var(--vscode-textLink-foreground);
      }
      .linked-item-summary {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .add-link-form {
        display: flex;
        gap: 8px;
        align-items: flex-end;
        flex-wrap: wrap;
        margin-top: 12px;
        padding: 12px;
        background-color: var(--vscode-editor-inactiveSelectionBackground);
        border-radius: 4px;
      }
      .add-link-form .form-group {
        margin-bottom: 0;
        flex: 1;
        min-width: 150px;
      }
      .add-link-form button {
        padding: 8px 16px;
      }
      
      /* Rich Text Editor Styles */
      .rich-editor-container {
        border: 1px solid var(--vscode-input-border);
        border-radius: 4px;
        overflow: hidden;
      }
      .rich-editor-toolbar {
        display: flex;
        gap: 4px;
        padding: 8px;
        background-color: var(--vscode-editor-inactiveSelectionBackground);
        border-bottom: 1px solid var(--vscode-input-border);
      }
      .rich-editor-toolbar button {
        padding: 4px 8px;
        font-size: 12px;
        background-color: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
        border: none;
        border-radius: 4px;
        cursor: pointer;
      }
      .rich-editor-toolbar button:hover {
        background-color: var(--vscode-button-secondaryHoverBackground);
      }
      .rich-editor {
        min-height: 200px;
        max-height: 400px;
        overflow-y: auto;
        padding: 12px;
        background-color: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        font-family: var(--vscode-font-family);
        font-size: 14px;
        line-height: 1.6;
      }
      .rich-editor:focus {
        outline: none;
      }
      .rich-editor img {
        max-width: 100%;
        height: auto;
        border-radius: 4px;
        margin: 8px 0;
        cursor: pointer;
        border: 2px solid transparent;
      }
      .rich-editor img:hover {
        border-color: var(--vscode-focusBorder);
      }
      .rich-editor img.selected {
        border-color: var(--vscode-button-background);
      }
      .rich-editor p {
        margin: 0 0 8px 0;
      }
      .rich-editor-placeholder {
        color: var(--vscode-input-placeholderForeground);
        pointer-events: none;
        position: absolute;
        top: 12px;
        left: 12px;
      }
      .rich-editor-wrapper {
        position: relative;
      }
      .image-upload-hint {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        margin-top: 4px;
      }
      .drop-zone-active {
        background-color: var(--vscode-editor-selectionBackground) !important;
        border: 2px dashed var(--vscode-focusBorder) !important;
      }
      
      /* 검색 가능한 드롭다운 */
      .searchable-select {
        position: relative;
      }
      .searchable-select-input {
        width: 100%;
        padding: 8px 12px;
        font-size: 14px;
        font-family: var(--vscode-font-family);
        color: var(--vscode-input-foreground);
        background-color: var(--vscode-input-background);
        border: 1px solid var(--vscode-input-border);
        border-radius: 4px;
      }
      .searchable-select-input:focus {
        outline: none;
        border-color: var(--vscode-focusBorder);
      }
      .searchable-select-dropdown {
        position: absolute;
        top: 100%;
        left: 0;
        right: 0;
        max-height: 200px;
        overflow-y: auto;
        background-color: var(--vscode-dropdown-background);
        border: 1px solid var(--vscode-dropdown-border);
        border-radius: 4px;
        z-index: 1000;
        display: none;
      }
      .searchable-select-dropdown.show {
        display: block;
      }
      .searchable-select-option {
        padding: 8px 12px;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .searchable-select-option:hover,
      .searchable-select-option.highlighted {
        background-color: var(--vscode-list-hoverBackground);
      }
      .searchable-select-option.selected {
        background-color: var(--vscode-list-activeSelectionBackground);
        color: var(--vscode-list-activeSelectionForeground);
      }
      .searchable-select-option .avatar {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background-color: var(--vscode-button-background);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        color: var(--vscode-button-foreground);
      }
      .searchable-select-clear {
        position: absolute;
        right: 8px;
        top: 50%;
        transform: translateY(-50%);
        background: none;
        border: none;
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
        padding: 4px;
        font-size: 16px;
      }
      .searchable-select-clear:hover {
        color: var(--vscode-foreground);
      }
      .no-results {
        padding: 12px;
        color: var(--vscode-descriptionForeground);
        text-align: center;
        font-style: italic;
      }
    `;
  }

  private getCreateFormHtml(
    projects: { key: string; name: string }[],
    issueTypes: { id: string; name: string }[],
    users: { accountId: string; displayName: string }[],
    labels: string[],
    selectedProject?: string
  ): string {
    return `
      <!DOCTYPE html>
      <html lang="ko">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>${this.getFormStyles()}</style>
      </head>
      <body>
        <h1>🆕 새 이슈 생성</h1>
        
        <div id="error-message" class="error-message"></div>
        
        <form id="issue-form">
          <div class="form-group">
            <label for="project">프로젝트 <span class="required">*</span></label>
            <select id="project" name="project" required>
              ${projects
                .map(
                  (p) =>
                    `<option value="${p.key}" ${
                      p.key === selectedProject ? "selected" : ""
                    }>${p.key} - ${this.escapeHtml(p.name)}</option>`
                )
                .join("")}
            </select>
          </div>
          
          <div class="form-group">
            <label for="issueType">이슈 타입 <span class="required">*</span></label>
            <select id="issueType" name="issueType" required>
              ${issueTypes
                .map(
                  (t) =>
                    `<option value="${t.id}">${this.escapeHtml(
                      t.name
                    )}</option>`
                )
                .join("")}
            </select>
          </div>
          
          <div class="form-group">
            <label for="summary">제목 <span class="required">*</span></label>
            <input type="text" id="summary" name="summary" required placeholder="이슈 제목을 입력하세요">
          </div>
          
          <div class="form-group">
            <label>설명</label>
            <div class="rich-editor-container">
              <div class="rich-editor-toolbar">
                <button type="button" onclick="insertImage()" title="이미지 삽입">🖼️ 이미지</button>
                <button type="button" onclick="document.execCommand('bold')" title="굵게">B</button>
                <button type="button" onclick="document.execCommand('italic')" title="기울임">I</button>
                <button type="button" onclick="document.execCommand('insertUnorderedList')" title="목록">• 목록</button>
              </div>
              <div class="rich-editor-wrapper">
                <div id="description" class="rich-editor" contenteditable="true"></div>
                <div id="description-placeholder" class="rich-editor-placeholder">설명을 입력하세요. 이미지를 붙여넣기하거나 드래그해서 추가할 수 있어요.</div>
              </div>
            </div>
            <div class="image-upload-hint">💡 Ctrl+V로 이미지 붙여넣기, 또는 이미지 파일을 드래그앤드롭 하세요</div>
            <input type="file" id="image-input" accept="image/*" style="display: none" multiple>
          </div>
          
          <div class="form-group">
            <label>담당자</label>
            <div class="searchable-select" id="assignee-container">
              <input type="text" class="searchable-select-input" id="assignee-search" 
                placeholder="담당자 검색..." autocomplete="off">
              <button type="button" class="searchable-select-clear" id="assignee-clear" style="display: none;">×</button>
              <input type="hidden" id="assignee" name="assignee" value="">
              <div class="searchable-select-dropdown" id="assignee-dropdown">
                <div class="searchable-select-option" data-value="">
                  <span class="avatar">-</span>
                  <span>담당자 없음</span>
                </div>
                ${users
                  .map(
                    (u) =>
                      `<div class="searchable-select-option" data-value="${u.accountId}">
                        <span class="avatar">${this.escapeHtml(
                          u.displayName.charAt(0).toUpperCase()
                        )}</span>
                        <span>${this.escapeHtml(u.displayName)}</span>
                      </div>`
                  )
                  .join("")}
              </div>
            </div>
          </div>
          
          <div class="form-group">
            <label>레이블</label>
            <div class="checkbox-group" id="labels-group">
              ${
                labels.length > 0
                  ? labels
                      .map(
                        (l) => `
                <label class="checkbox-item">
                  <input type="checkbox" name="labels" value="${this.escapeHtml(
                    l
                  )}">
                  ${this.escapeHtml(l)}
                </label>
              `
                      )
                      .join("")
                  : '<span style="color: var(--vscode-descriptionForeground);">사용 가능한 레이블이 없어요</span>'
              }
            </div>
          </div>
          
          <div class="actions">
            <button type="submit" class="primary">이슈 생성</button>
            <button type="button" class="secondary" onclick="cancel()">취소</button>
          </div>
        </form>
        
        <script>
          const vscode = acquireVsCodeApi();
          const editor = document.getElementById('description');
          const placeholder = document.getElementById('description-placeholder');
          const imageInput = document.getElementById('image-input');
          let imageCounter = 0;
          
          // 플레이스홀더 관리
          function updatePlaceholder() {
            const isEmpty = !editor.textContent.trim() && !editor.querySelector('img');
            placeholder.style.display = isEmpty ? 'block' : 'none';
          }
          
          editor.addEventListener('input', updatePlaceholder);
          editor.addEventListener('focus', () => placeholder.style.opacity = '0.5');
          editor.addEventListener('blur', () => placeholder.style.opacity = '1');
          
          // 이미지 붙여넣기
          editor.addEventListener('paste', function(e) {
            const items = e.clipboardData?.items;
            if (!items) return;
            
            for (const item of items) {
              if (item.type.startsWith('image/')) {
                e.preventDefault();
                const file = item.getAsFile();
                if (file) {
                  insertImageFile(file);
                }
                return;
              }
            }
          });
          
          // 드래그 앤 드롭
          editor.addEventListener('dragover', function(e) {
            e.preventDefault();
            editor.classList.add('drop-zone-active');
          });
          
          editor.addEventListener('dragleave', function(e) {
            editor.classList.remove('drop-zone-active');
          });
          
          editor.addEventListener('drop', function(e) {
            e.preventDefault();
            editor.classList.remove('drop-zone-active');
            
            const files = e.dataTransfer?.files;
            if (files) {
              for (const file of files) {
                if (file.type.startsWith('image/')) {
                  insertImageFile(file);
                }
              }
            }
          });
          
          // 이미지 삽입 버튼
          function insertImage() {
            imageInput.click();
          }
          
          imageInput.addEventListener('change', function() {
            for (const file of this.files) {
              if (file.type.startsWith('image/')) {
                insertImageFile(file);
              }
            }
            this.value = '';
          });
          
          // 이미지 파일을 에디터에 삽입
          function insertImageFile(file) {
            const reader = new FileReader();
            reader.onload = function(e) {
              const imageId = 'img_' + (++imageCounter) + '_' + Date.now();
              const base64 = e.target.result.split(',')[1];
              
              // 이미지를 백엔드에 저장
              vscode.postMessage({
                command: 'storeImage',
                imageId: imageId,
                imageData: base64,
                imageMimeType: file.type
              });
              
              // 에디터에 이미지 삽입
              const img = document.createElement('img');
              img.src = e.target.result;
              img.dataset.imageId = imageId;
              img.onclick = function() {
                document.querySelectorAll('.rich-editor img').forEach(i => i.classList.remove('selected'));
                this.classList.add('selected');
              };
              
              // 현재 커서 위치에 삽입
              const selection = window.getSelection();
              if (selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (editor.contains(range.commonAncestorContainer)) {
                  range.insertNode(img);
                  range.setStartAfter(img);
                  range.collapse(true);
                  selection.removeAllRanges();
                  selection.addRange(range);
                } else {
                  editor.appendChild(img);
                }
              } else {
                editor.appendChild(img);
              }
              
              updatePlaceholder();
            };
            reader.readAsDataURL(file);
          }
          
          // Delete 키로 선택된 이미지 삭제
          document.addEventListener('keydown', function(e) {
            if (e.key === 'Delete' || e.key === 'Backspace') {
              const selected = editor.querySelector('img.selected');
              if (selected) {
                e.preventDefault();
                selected.remove();
                updatePlaceholder();
              }
            }
          });
          
          // 에디터에서 텍스트 추출 (이미지 제외)
          function getEditorText() {
            const clone = editor.cloneNode(true);
            // 이미지를 플레이스홀더로 대체
            clone.querySelectorAll('img').forEach((img, idx) => {
              const placeholder = document.createTextNode('[이미지 ' + (idx + 1) + ']');
              img.parentNode.replaceChild(placeholder, img);
            });
            return clone.textContent || clone.innerText || '';
          }
          
          // 프로젝트 변경 시 데이터 다시 로드
          document.getElementById('project').addEventListener('change', function() {
            vscode.postMessage({
              command: 'loadProjectData',
              projectKey: this.value
            });
          });
          
          // 프로젝트 데이터 업데이트 수신
          window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'updateProjectData') {
              const issueTypeSelect = document.getElementById('issueType');
              issueTypeSelect.innerHTML = message.issueTypes.map(t => 
                '<option value="' + t.id + '">' + escapeHtml(t.name) + '</option>'
              ).join('');
              
              // 담당자 목록 업데이트 (검색 드롭다운용)
              if (message.users) {
                currentUsers = message.users;
                selectAssignee('', ''); // 선택 초기화
              }
              
              const labelsGroup = document.getElementById('labels-group');
              if (message.labels.length > 0) {
                labelsGroup.innerHTML = message.labels.map(l => 
                  '<label class="checkbox-item">' +
                  '<input type="checkbox" name="labels" value="' + escapeHtml(l) + '">' +
                  escapeHtml(l) +
                  '</label>'
                ).join('');
              } else {
                labelsGroup.innerHTML = '<span style="color: var(--vscode-descriptionForeground);">사용 가능한 레이블이 없어요</span>';
              }
            } else if (message.command === 'error') {
              showError(message.message);
            }
          });
          
          // 폼 제출
          document.getElementById('issue-form').addEventListener('submit', function(e) {
            e.preventDefault();
            
            const formData = new FormData(this);
            const labels = Array.from(document.querySelectorAll('input[name="labels"]:checked'))
              .map(cb => cb.value);
            
            vscode.postMessage({
              command: 'createIssue',
              projectKey: formData.get('project'),
              issueTypeId: formData.get('issueType'),
              summary: formData.get('summary'),
              description: getEditorText(),
              assigneeAccountId: formData.get('assignee'),
              labels: labels
            });
          });
          
          function cancel() {
            vscode.postMessage({ command: 'cancel' });
          }
          
          function showError(message) {
            const errorEl = document.getElementById('error-message');
            errorEl.textContent = message;
            errorEl.classList.add('show');
          }
          
          function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
          }
          
          // 체크박스 스타일 토글
          document.addEventListener('change', function(e) {
            if (e.target.type === 'checkbox' && e.target.name === 'labels') {
              e.target.parentElement.classList.toggle('checked', e.target.checked);
            }
          });
          
          // 담당자 검색 기능
          const assigneeSearch = document.getElementById('assignee-search');
          const assigneeDropdown = document.getElementById('assignee-dropdown');
          const assigneeHidden = document.getElementById('assignee');
          const assigneeClear = document.getElementById('assignee-clear');
          let currentUsers = ${JSON.stringify(users)};
          
          assigneeSearch.addEventListener('focus', function() {
            filterAssignees('');
            assigneeDropdown.classList.add('show');
          });
          
          assigneeSearch.addEventListener('input', function() {
            filterAssignees(this.value);
            assigneeDropdown.classList.add('show');
          });
          
          document.addEventListener('click', function(e) {
            if (!e.target.closest('#assignee-container')) {
              assigneeDropdown.classList.remove('show');
            }
          });
          
          function filterAssignees(query) {
            const q = query.toLowerCase();
            let html = '<div class="searchable-select-option" data-value=""><span class="avatar">-</span><span>담당자 없음</span></div>';
            
            const filtered = currentUsers.filter(u => 
              u.displayName.toLowerCase().includes(q)
            );
            
            if (filtered.length > 0) {
              html += filtered.map(u => 
                '<div class="searchable-select-option" data-value="' + u.accountId + '">' +
                '<span class="avatar">' + escapeHtml(u.displayName.charAt(0).toUpperCase()) + '</span>' +
                '<span>' + escapeHtml(u.displayName) + '</span></div>'
              ).join('');
            } else if (q) {
              html += '<div class="no-results">검색 결과가 없어요</div>';
            }
            
            assigneeDropdown.innerHTML = html;
            
            // 옵션 클릭 이벤트 재등록
            assigneeDropdown.querySelectorAll('.searchable-select-option').forEach(opt => {
              opt.addEventListener('click', function() {
                selectAssignee(this.dataset.value, this.querySelector('span:last-child')?.textContent || '');
              });
            });
          }
          
          function selectAssignee(accountId, displayName) {
            assigneeHidden.value = accountId;
            if (accountId) {
              assigneeSearch.value = displayName;
              assigneeClear.style.display = 'block';
            } else {
              assigneeSearch.value = '';
              assigneeClear.style.display = 'none';
            }
            assigneeDropdown.classList.remove('show');
          }
          
          assigneeClear.addEventListener('click', function(e) {
            e.stopPropagation();
            selectAssignee('', '');
            assigneeSearch.focus();
          });
          
          // 프로젝트 변경 시 담당자 목록도 업데이트
          window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'updateProjectData' && message.users) {
              currentUsers = message.users;
              selectAssignee('', ''); // 선택 초기화
            }
          });
        </script>
      </body>
      </html>
    `;
  }

  private getEditFormHtml(
    issue: JiraIssue,
    users: { accountId: string; displayName: string }[],
    allLabels: string[],
    linkTypes: { id: string; name: string; inward: string; outward: string }[]
  ): string {
    const description = this.jiraClient.convertAdfToText(
      issue.fields.description
    );
    const currentLabels = issue.fields.labels || [];
    const linkedIssues = issue.fields.issuelinks || [];

    // 모든 레이블 (기존 + 사용 가능한)
    const allLabelSet = new Set([...currentLabels, ...allLabels]);
    const sortedLabels = Array.from(allLabelSet).sort();

    return `
      <!DOCTYPE html>
      <html lang="ko">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>${this.getFormStyles()}</style>
      </head>
      <body>
        <h1>✏️ 이슈 수정: ${this.escapeHtml(issue.key)}</h1>
        
        <div id="error-message" class="error-message"></div>
        
        <form id="issue-form">
          <div class="form-group">
            <label for="summary">제목 <span class="required">*</span></label>
            <input type="text" id="summary" name="summary" required 
              value="${this.escapeHtml(issue.fields.summary)}">
          </div>
          
          <div class="form-group">
            <label>설명</label>
            <div class="rich-editor-container">
              <div class="rich-editor-toolbar">
                <button type="button" onclick="insertImage()" title="이미지 삽입">🖼️ 이미지</button>
                <button type="button" onclick="document.execCommand('bold')" title="굵게">B</button>
                <button type="button" onclick="document.execCommand('italic')" title="기울임">I</button>
                <button type="button" onclick="document.execCommand('insertUnorderedList')" title="목록">• 목록</button>
              </div>
              <div class="rich-editor-wrapper">
                <div id="description" class="rich-editor" contenteditable="true">${this.escapeHtml(
                  description
                )}</div>
              </div>
            </div>
            <div class="image-upload-hint">💡 Ctrl+V로 이미지 붙여넣기, 또는 이미지 파일을 드래그앤드롭 하세요</div>
            <input type="file" id="image-input" accept="image/*" style="display: none" multiple>
          </div>
          
          <div class="form-group">
            <label>담당자</label>
            <div class="searchable-select" id="assignee-container">
              <input type="text" class="searchable-select-input" id="assignee-search" 
                value="${
                  issue.fields.assignee
                    ? this.escapeHtml(issue.fields.assignee.displayName)
                    : ""
                }"
                placeholder="담당자 검색..." autocomplete="off">
              <button type="button" class="searchable-select-clear" id="assignee-clear" 
                style="${issue.fields.assignee ? "" : "display: none;"}">×</button>
              <input type="hidden" id="assignee" name="assignee" 
                value="${issue.fields.assignee?.accountId || ""}">
              <div class="searchable-select-dropdown" id="assignee-dropdown">
                <div class="searchable-select-option" data-value="">
                  <span class="avatar">-</span>
                  <span>담당자 없음</span>
                </div>
                ${users
                  .map(
                    (u) =>
                      `<div class="searchable-select-option${
                        issue.fields.assignee?.accountId === u.accountId
                          ? " selected"
                          : ""
                      }" data-value="${u.accountId}">
                        <span class="avatar">${this.escapeHtml(
                          u.displayName.charAt(0).toUpperCase()
                        )}</span>
                        <span>${this.escapeHtml(u.displayName)}</span>
                      </div>`
                  )
                  .join("")}
              </div>
            </div>
          </div>
          
          <div class="form-group">
            <label>레이블</label>
            <div class="checkbox-group" id="labels-group">
              ${
                sortedLabels.length > 0
                  ? sortedLabels
                      .map(
                        (l) => `
                <label class="checkbox-item ${
                  currentLabels.includes(l) ? "checked" : ""
                }">
                  <input type="checkbox" name="labels" value="${this.escapeHtml(
                    l
                  )}" ${currentLabels.includes(l) ? "checked" : ""}>
                  ${this.escapeHtml(l)}
                </label>
              `
                      )
                      .join("")
                  : '<span style="color: var(--vscode-descriptionForeground);">사용 가능한 레이블이 없어요</span>'
              }
            </div>
          </div>
          
          <div class="actions">
            <button type="submit" class="primary">저장</button>
            <button type="button" class="secondary" onclick="cancel()">취소</button>
          </div>
        </form>
        
        <div class="section">
          <div class="section-title">🔗 연결된 이슈</div>
          ${
            linkedIssues.length > 0
              ? linkedIssues
                  .map((link) => {
                    const linkedIssue = link.inwardIssue || link.outwardIssue;
                    const linkType = link.inwardIssue
                      ? link.type.inward
                      : link.type.outward;
                    if (!linkedIssue) return "";
                    return `
                  <div class="linked-item">
                    <span class="linked-item-type">${this.escapeHtml(
                      linkType
                    )}</span>
                    <span class="linked-item-key">${this.escapeHtml(
                      linkedIssue.key
                    )}</span>
                    <span class="linked-item-summary">${this.escapeHtml(
                      linkedIssue.fields.summary
                    )}</span>
                  </div>
                `;
                  })
                  .join("")
              : '<p style="color: var(--vscode-descriptionForeground); font-style: italic;">연결된 이슈가 없어요</p>'
          }
          
          <div class="add-link-form">
            <div class="form-group">
              <label for="linkType">연결 유형</label>
              <select id="linkType" name="linkType">
                ${linkTypes
                  .flatMap((lt) => [
                    `<option value="${lt.id}:outward">${this.escapeHtml(
                      lt.outward
                    )} (이 이슈가...)</option>`,
                    `<option value="${lt.id}:inward">${this.escapeHtml(
                      lt.inward
                    )} (다른 이슈가...)</option>`,
                  ])
                  .join("")}
              </select>
            </div>
            <div class="form-group">
              <label for="targetIssue">이슈 키</label>
              <input type="text" id="targetIssue" name="targetIssue" placeholder="PROJ-123">
            </div>
            <button type="button" class="secondary" onclick="addLink()">연결 추가</button>
          </div>
        </div>
        
        <script>
          const vscode = acquireVsCodeApi();
          const editor = document.getElementById('description');
          const imageInput = document.getElementById('image-input');
          let imageCounter = 0;
          
          // 이미지 붙여넣기
          editor.addEventListener('paste', function(e) {
            const items = e.clipboardData?.items;
            if (!items) return;
            
            for (const item of items) {
              if (item.type.startsWith('image/')) {
                e.preventDefault();
                const file = item.getAsFile();
                if (file) {
                  insertImageFile(file);
                }
                return;
              }
            }
          });
          
          // 드래그 앤 드롭
          editor.addEventListener('dragover', function(e) {
            e.preventDefault();
            editor.classList.add('drop-zone-active');
          });
          
          editor.addEventListener('dragleave', function(e) {
            editor.classList.remove('drop-zone-active');
          });
          
          editor.addEventListener('drop', function(e) {
            e.preventDefault();
            editor.classList.remove('drop-zone-active');
            
            const files = e.dataTransfer?.files;
            if (files) {
              for (const file of files) {
                if (file.type.startsWith('image/')) {
                  insertImageFile(file);
                }
              }
            }
          });
          
          // 이미지 삽입 버튼
          function insertImage() {
            imageInput.click();
          }
          
          imageInput.addEventListener('change', function() {
            for (const file of this.files) {
              if (file.type.startsWith('image/')) {
                insertImageFile(file);
              }
            }
            this.value = '';
          });
          
          // 이미지 파일을 에디터에 삽입
          function insertImageFile(file) {
            const reader = new FileReader();
            reader.onload = function(e) {
              const imageId = 'img_' + (++imageCounter) + '_' + Date.now();
              const base64 = e.target.result.split(',')[1];
              
              // 이미지를 백엔드에 저장
              vscode.postMessage({
                command: 'storeImage',
                imageId: imageId,
                imageData: base64,
                imageMimeType: file.type
              });
              
              // 에디터에 이미지 삽입
              const img = document.createElement('img');
              img.src = e.target.result;
              img.dataset.imageId = imageId;
              img.onclick = function() {
                document.querySelectorAll('.rich-editor img').forEach(i => i.classList.remove('selected'));
                this.classList.add('selected');
              };
              
              // 현재 커서 위치에 삽입
              const selection = window.getSelection();
              if (selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (editor.contains(range.commonAncestorContainer)) {
                  range.insertNode(img);
                  range.setStartAfter(img);
                  range.collapse(true);
                  selection.removeAllRanges();
                  selection.addRange(range);
                } else {
                  editor.appendChild(img);
                }
              } else {
                editor.appendChild(img);
              }
            };
            reader.readAsDataURL(file);
          }
          
          // Delete 키로 선택된 이미지 삭제
          document.addEventListener('keydown', function(e) {
            if (e.key === 'Delete' || e.key === 'Backspace') {
              const selected = editor.querySelector('img.selected');
              if (selected) {
                e.preventDefault();
                selected.remove();
              }
            }
          });
          
          // 에디터에서 텍스트 추출 (이미지 제외)
          function getEditorText() {
            const clone = editor.cloneNode(true);
            clone.querySelectorAll('img').forEach((img, idx) => {
              const placeholder = document.createTextNode('[이미지 ' + (idx + 1) + ']');
              img.parentNode.replaceChild(placeholder, img);
            });
            return clone.textContent || clone.innerText || '';
          }
          
          // 에러 메시지 수신
          window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'error') {
              showError(message.message);
            }
          });
          
          // 폼 제출
          document.getElementById('issue-form').addEventListener('submit', function(e) {
            e.preventDefault();
            
            const formData = new FormData(this);
            const labels = Array.from(document.querySelectorAll('input[name="labels"]:checked'))
              .map(cb => cb.value);
            
            vscode.postMessage({
              command: 'updateIssue',
              summary: formData.get('summary'),
              description: getEditorText(),
              assigneeAccountId: formData.get('assignee'),
              labels: labels
            });
          });
          
          function addLink() {
            const linkTypeValue = document.getElementById('linkType').value;
            const targetIssue = document.getElementById('targetIssue').value.trim();
            
            if (!targetIssue) {
              showError('연결할 이슈 키를 입력해주세요.');
              return;
            }
            
            const [linkTypeId, direction] = linkTypeValue.split(':');
            
            vscode.postMessage({
              command: 'addIssueLink',
              linkTypeId: linkTypeId,
              linkDirection: direction,
              targetIssueKey: targetIssue
            });
          }
          
          function cancel() {
            vscode.postMessage({ command: 'cancel' });
          }
          
          function showError(message) {
            const errorEl = document.getElementById('error-message');
            errorEl.textContent = message;
            errorEl.classList.add('show');
            setTimeout(() => errorEl.classList.remove('show'), 5000);
          }
          
          // 체크박스 스타일 토글
          document.addEventListener('change', function(e) {
            if (e.target.type === 'checkbox' && e.target.name === 'labels') {
              e.target.parentElement.classList.toggle('checked', e.target.checked);
            }
          });
          
          // 담당자 검색 기능
          const assigneeSearch = document.getElementById('assignee-search');
          const assigneeDropdown = document.getElementById('assignee-dropdown');
          const assigneeHidden = document.getElementById('assignee');
          const assigneeClear = document.getElementById('assignee-clear');
          const allUsers = ${JSON.stringify(users)};
          
          function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
          }
          
          assigneeSearch.addEventListener('focus', function() {
            filterAssignees('');
            assigneeDropdown.classList.add('show');
          });
          
          assigneeSearch.addEventListener('input', function() {
            filterAssignees(this.value);
            assigneeDropdown.classList.add('show');
          });
          
          document.addEventListener('click', function(e) {
            if (!e.target.closest('#assignee-container')) {
              assigneeDropdown.classList.remove('show');
            }
          });
          
          function filterAssignees(query) {
            const q = query.toLowerCase();
            let html = '<div class="searchable-select-option" data-value=""><span class="avatar">-</span><span>담당자 없음</span></div>';
            
            const filtered = allUsers.filter(u => 
              u.displayName.toLowerCase().includes(q)
            );
            
            if (filtered.length > 0) {
              html += filtered.map(u => 
                '<div class="searchable-select-option' + 
                (assigneeHidden.value === u.accountId ? ' selected' : '') + 
                '" data-value="' + u.accountId + '">' +
                '<span class="avatar">' + escapeHtml(u.displayName.charAt(0).toUpperCase()) + '</span>' +
                '<span>' + escapeHtml(u.displayName) + '</span></div>'
              ).join('');
            } else if (q) {
              html += '<div class="no-results">검색 결과가 없어요</div>';
            }
            
            assigneeDropdown.innerHTML = html;
            
            // 옵션 클릭 이벤트 재등록
            assigneeDropdown.querySelectorAll('.searchable-select-option').forEach(opt => {
              opt.addEventListener('click', function() {
                selectAssignee(this.dataset.value, this.querySelector('span:last-child')?.textContent || '');
              });
            });
          }
          
          function selectAssignee(accountId, displayName) {
            assigneeHidden.value = accountId;
            if (accountId) {
              assigneeSearch.value = displayName;
              assigneeClear.style.display = 'block';
            } else {
              assigneeSearch.value = '';
              assigneeClear.style.display = 'none';
            }
            assigneeDropdown.classList.remove('show');
          }
          
          assigneeClear.addEventListener('click', function(e) {
            e.stopPropagation();
            selectAssignee('', '');
            assigneeSearch.focus();
          });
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
    IssueFormPanel.currentPanel = undefined;

    this.panel.dispose();

    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
