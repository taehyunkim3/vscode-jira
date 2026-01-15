import * as vscode from "vscode";
import { JiraClient } from "../jira/client";
import { JiraIssue } from "../jira/types";

/**
 * Jira 이슈를 TreeView에 표시하기 위한 TreeItem
 */
export class JiraIssueTreeItem extends vscode.TreeItem {
  constructor(
    public readonly issue: JiraIssue,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(issue.key, collapsibleState);

    this.label = `${issue.key}`;
    this.description = issue.fields.summary;
    this.tooltip = this.createTooltip();
    this.contextValue = "jiraIssue";

    // 이슈 타입에 따른 아이콘
    this.iconPath = this.getIconPath();

    // 클릭 시 이슈 상세 보기
    this.command = {
      command: "jira.showIssueDetail",
      title: "Show Issue Detail",
      arguments: [issue.key],
    };
  }

  private createTooltip(): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.appendMarkdown(
      `**${this.issue.key}**: ${this.issue.fields.summary}\n\n`
    );
    md.appendMarkdown(`- **Status**: ${this.issue.fields.status.name}\n`);
    md.appendMarkdown(`- **Type**: ${this.issue.fields.issuetype.name}\n`);
    if (this.issue.fields.priority) {
      md.appendMarkdown(`- **Priority**: ${this.issue.fields.priority.name}\n`);
    }
    if (this.issue.fields.assignee) {
      md.appendMarkdown(
        `- **Assignee**: ${this.issue.fields.assignee.displayName}\n`
      );
    }
    return md;
  }

  private getIconPath(): vscode.ThemeIcon {
    const typeName = this.issue.fields.issuetype.name.toLowerCase();

    if (typeName.includes("bug")) {
      return new vscode.ThemeIcon("bug", new vscode.ThemeColor("charts.red"));
    }
    if (typeName.includes("story")) {
      return new vscode.ThemeIcon(
        "bookmark",
        new vscode.ThemeColor("charts.green")
      );
    }
    if (typeName.includes("task")) {
      return new vscode.ThemeIcon(
        "check",
        new vscode.ThemeColor("charts.blue")
      );
    }
    if (typeName.includes("epic")) {
      return new vscode.ThemeIcon(
        "zap",
        new vscode.ThemeColor("charts.purple")
      );
    }
    if (typeName.includes("subtask") || typeName.includes("sub-task")) {
      return new vscode.ThemeIcon(
        "git-commit",
        new vscode.ThemeColor("charts.yellow")
      );
    }

    return new vscode.ThemeIcon("issues");
  }
}

/**
 * 담당자 필터 타입
 */
export type AssigneeFilterType =
  | "mine" // 내가 담당자
  | "unassigned" // 담당자 없음
  | "mine+unassigned" // 내 이슈 + 담당자 없음
  | "all" // 전체
  | { accountId: string; displayName: string }; // 특정 사용자

/**
 * Jira 이슈 목록을 사이드바에 표시하는 TreeDataProvider
 */
export class JiraIssueTreeProvider
  implements vscode.TreeDataProvider<JiraIssueTreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    JiraIssueTreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private issues: JiraIssue[] = [];
  private isLoading = false;
  private statusFilter: string | null = null;
  private projectFilter: string | null = null;
  private assigneeFilter: AssigneeFilterType = "mine";

  constructor(private readonly jiraClient: JiraClient) {}

  /**
   * 프로젝트 필터 설정
   */
  setProjectFilter(project: string | null): void {
    this.projectFilter = project;
  }

  /**
   * 현재 프로젝트 필터 반환
   */
  getProjectFilter(): string | null {
    return this.projectFilter;
  }

  /**
   * 담당자 필터 설정
   */
  setAssigneeFilter(filter: AssigneeFilterType): void {
    this.assigneeFilter = filter;
  }

  /**
   * 현재 담당자 필터 반환
   */
  getAssigneeFilter(): AssigneeFilterType {
    return this.assigneeFilter;
  }

  /**
   * 담당자 필터 레이블 반환
   */
  getAssigneeFilterLabel(): string {
    if (this.assigneeFilter === "mine") return "내 이슈";
    if (this.assigneeFilter === "unassigned") return "담당자 없음";
    if (this.assigneeFilter === "mine+unassigned")
      return "내 이슈 + 담당자 없음";
    if (this.assigneeFilter === "all") return "전체";
    if (typeof this.assigneeFilter === "object")
      return this.assigneeFilter.displayName;
    return "알 수 없음";
  }

  /**
   * 상태 필터 설정
   */
  setStatusFilter(status: string | null): void {
    this.statusFilter = status;
    this._onDidChangeTreeData.fire();
  }

  /**
   * 현재 상태 필터 반환
   */
  getStatusFilter(): string | null {
    return this.statusFilter;
  }

  /**
   * 사용 가능한 상태 목록 반환
   */
  getAvailableStatuses(): string[] {
    const statuses = new Set<string>();
    for (const issue of this.issues) {
      statuses.add(issue.fields.status.name);
    }
    return Array.from(statuses).sort();
  }

  /**
   * 사용 가능한 담당자 목록 반환
   */
  getAvailableAssignees(): { accountId: string; displayName: string }[] {
    const assignees = new Map<string, string>();
    for (const issue of this.issues) {
      if (issue.fields.assignee) {
        assignees.set(
          issue.fields.assignee.accountId,
          issue.fields.assignee.displayName
        );
      }
    }
    return Array.from(assignees.entries())
      .map(([accountId, displayName]) => ({ accountId, displayName }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  /**
   * JQL 쿼리 생성
   */
  private buildJql(): string {
    const conditions: string[] = [];

    // 프로젝트 필터
    if (this.projectFilter) {
      conditions.push(`project = ${this.projectFilter}`);
    }

    // 담당자 필터
    if (this.assigneeFilter === "mine") {
      conditions.push("assignee = currentUser()");
    } else if (this.assigneeFilter === "unassigned") {
      conditions.push("assignee IS EMPTY");
    } else if (this.assigneeFilter === "mine+unassigned") {
      conditions.push("(assignee = currentUser() OR assignee IS EMPTY)");
    } else if (typeof this.assigneeFilter === "object") {
      conditions.push(`assignee = "${this.assigneeFilter.accountId}"`);
    }
    // 'all'인 경우 담당자 조건 없음

    // 미해결 이슈만
    conditions.push("resolution = Unresolved");

    const jql = conditions.join(" AND ") + " ORDER BY updated DESC";
    return jql;
  }

  /**
   * 이슈 목록 새로고침
   */
  async refresh(): Promise<void> {
    if (this.isLoading) {
      return;
    }

    this.isLoading = true;

    try {
      if (!this.jiraClient.isConfigured()) {
        this.issues = [];
        vscode.window.showWarningMessage(
          'Jira 설정이 필요해요. "Jira: Configure Connection" 명령을 실행해주세요.'
        );
        return;
      }

      const jql = this.buildJql();
      const result = await this.jiraClient.searchIssues(jql);
      this.issues = result.issues;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      vscode.window.showErrorMessage(
        `이슈 목록을 불러오는데 실패했어요: ${message}`
      );
      this.issues = [];
    } finally {
      this.isLoading = false;
      this._onDidChangeTreeData.fire();
    }
  }

  getTreeItem(element: JiraIssueTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<JiraIssueTreeItem[]> {
    if (!this.jiraClient.isConfigured()) {
      return Promise.resolve([]);
    }

    let filteredIssues = this.issues;

    // 상태 필터 적용 (클라이언트 사이드)
    if (this.statusFilter) {
      filteredIssues = this.issues.filter(
        (issue) => issue.fields.status.name === this.statusFilter
      );
    }

    return Promise.resolve(
      filteredIssues.map(
        (issue) =>
          new JiraIssueTreeItem(issue, vscode.TreeItemCollapsibleState.None)
      )
    );
  }

  /**
   * 이슈 키로 이슈 찾기
   */
  findIssue(issueKey: string): JiraIssue | undefined {
    return this.issues.find((issue) => issue.key === issueKey);
  }
}
