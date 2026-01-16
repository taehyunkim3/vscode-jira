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
    // 상태 이름을 description 앞에 텍스트로 명시 ([Status] Summary)
    this.description = `[${issue.fields.status.name}] ${issue.fields.summary}`;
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
    const statusName = this.issue.fields.status.name.toLowerCase();

    // 상태에 따른 색상 구분 (Chip 효과)
    // To Do / Open -> Blue/Grey
    if (
      statusName.includes("to do") ||
      statusName.includes("open") ||
      statusName.includes("backlog")
    ) {
      return new vscode.ThemeIcon(
        "circle-outline",
        new vscode.ThemeColor("charts.blue")
      );
    }

    // In Progress -> Yellow/Orange
    if (
      statusName.includes("in progress") ||
      statusName.includes("doing") ||
      statusName.includes("진행")
    ) {
      return new vscode.ThemeIcon(
        "circle-filled",
        new vscode.ThemeColor("charts.yellow")
      );
    }

    // Done / Closed -> Green
    if (
      statusName.includes("done") ||
      statusName.includes("closed") ||
      statusName.includes("완료") ||
      statusName.includes("resolved")
    ) {
      return new vscode.ThemeIcon(
        "pass-filled",
        new vscode.ThemeColor("charts.green")
      );
    }

    // Blocked / Review -> Red/Purple
    if (statusName.includes("block") || statusName.includes("hold")) {
      return new vscode.ThemeIcon("stop", new vscode.ThemeColor("charts.red"));
    }

    if (statusName.includes("review") || statusName.includes("qa")) {
      return new vscode.ThemeIcon(
        "eye",
        new vscode.ThemeColor("charts.purple")
      );
    }

    // 기본 - 이슈 타입 아이콘 유지하되 색상은 회색
    const typeName = this.issue.fields.issuetype.name.toLowerCase();
    if (typeName.includes("bug")) return new vscode.ThemeIcon("bug");
    if (typeName.includes("story")) return new vscode.ThemeIcon("bookmark");

    return new vscode.ThemeIcon("circle-outline");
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
 * Jira 상태 그룹 (폴더 역할)
 */
export class JiraStatusGroupTreeItem extends vscode.TreeItem {
  constructor(
    public readonly statusName: string,
    public readonly count: number,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(statusName, collapsibleState);
    this.label = statusName;
    this.description = `${count} items`;
    this.contextValue = "jiraStatusGroup";
    this.iconPath = new vscode.ThemeIcon("tag");
  }
}

/**
 * Jira 이슈 목록을 사이드바에 표시하는 TreeDataProvider
 */
export class JiraIssueTreeProvider
  implements
    vscode.TreeDataProvider<JiraIssueTreeItem | JiraStatusGroupTreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    JiraIssueTreeItem | JiraStatusGroupTreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private issues: JiraIssue[] = [];
  private isLoading = false;
  private statusFilters: Set<string> = new Set();
  private projectFilter: string | null = null;
  private assigneeFilter: AssigneeFilterType = "mine";

  constructor(private readonly jiraClient: JiraClient) {
    // 설정에서 기본 담당자 필터 로드
    this.loadDefaultSettings();
  }

  /**
   * 설정에서 기본값 로드
   */
  private loadDefaultSettings(): void {
    const config = vscode.workspace.getConfiguration("jira");
    const defaultFilter = config.get<string>("defaultAssigneeFilter", "mine");
    if (
      defaultFilter === "mine" ||
      defaultFilter === "unassigned" ||
      defaultFilter === "mine+unassigned" ||
      defaultFilter === "all"
    ) {
      this.assigneeFilter = defaultFilter;
    }
  }

  /**
   * 허용된 프로젝트 목록 가져오기
   */
  getAllowedProjects(): string[] {
    const config = vscode.workspace.getConfiguration("jira");
    return config.get<string[]>("allowedProjects", []);
  }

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
   * 상태 필터 설정 (다중 선택)
   */
  setStatusFilters(statuses: string[]): void {
    this.statusFilters = new Set(statuses);
    this._onDidChangeTreeData.fire();
  }

  /**
   * 현재 상태 필터 목록 반환
   */
  getStatusFilters(): string[] {
    return Array.from(this.statusFilters);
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

    // 프로젝트 필터 (UI 선택 또는 설정의 허용된 프로젝트)
    if (this.projectFilter) {
      conditions.push(`project = ${this.projectFilter}`);
    } else {
      // 허용된 프로젝트가 설정되어 있으면 그것만 조회
      const allowedProjects = this.getAllowedProjects();
      if (allowedProjects.length > 0) {
        const projectList = allowedProjects.map((p) => `"${p}"`).join(", ");
        conditions.push(`project IN (${projectList})`);
      }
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

  getTreeItem(
    element: JiraIssueTreeItem | JiraStatusGroupTreeItem
  ): vscode.TreeItem {
    return element;
  }

  getChildren(
    element?: JiraIssueTreeItem | JiraStatusGroupTreeItem
  ): Thenable<(JiraIssueTreeItem | JiraStatusGroupTreeItem)[]> {
    if (!this.jiraClient.isConfigured()) {
      return Promise.resolve([]);
    }

    // 그룹화된 상태 폴더 내부의 이슈들 반환
    if (element instanceof JiraStatusGroupTreeItem) {
      const statusName = element.statusName;
      const issuesInGroup = this.issues.filter(
        (issue) => issue.fields.status.name === statusName
      );
      return Promise.resolve(
        issuesInGroup.map(
          (issue) =>
            new JiraIssueTreeItem(issue, vscode.TreeItemCollapsibleState.None)
        )
      );
    }

    // 최상위 목록 (루트)
    let filteredIssues = this.issues;

    // 상태 필터 적용
    if (this.statusFilters.size > 0) {
      filteredIssues = this.issues.filter((issue) =>
        this.statusFilters.has(issue.fields.status.name)
      );
    }

    // 그룹화 적용: 필터가 없거나(전체 보기) 2개 이상 선택된 경우
    if (this.statusFilters.size === 0 || this.statusFilters.size >= 2) {
      const groups = new Map<string, number>();
      for (const issue of filteredIssues) {
        const status = issue.fields.status.name;
        groups.set(status, (groups.get(status) || 0) + 1);
      }

      const groupItems: JiraStatusGroupTreeItem[] = [];
      const sortedStatuses = Array.from(groups.keys()).sort();

      for (const status of sortedStatuses) {
        groupItems.push(
          new JiraStatusGroupTreeItem(
            status,
            groups.get(status)!,
            vscode.TreeItemCollapsibleState.Expanded
          )
        );
      }
      return Promise.resolve(groupItems);
    }

    // 필터가 1개만 선택된 경우: 플랫 리스트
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

  /**
   * 현재 상태 그룹 수 반환 (드래그 앤 드롭 가능 여부 판단용)
   */
  getStatusGroupCount(): number {
    let filteredIssues = this.issues;
    if (this.statusFilters.size > 0) {
      filteredIssues = this.issues.filter((issue) =>
        this.statusFilters.has(issue.fields.status.name)
      );
    }

    const statuses = new Set<string>();
    for (const issue of filteredIssues) {
      statuses.add(issue.fields.status.name);
    }
    return statuses.size;
  }
}

/**
 * 드래그 앤 드롭 컨트롤러 - 이슈를 다른 상태 그룹으로 이동
 */
export class JiraIssueDragAndDropController
  implements
    vscode.TreeDragAndDropController<
      JiraIssueTreeItem | JiraStatusGroupTreeItem
    >
{
  readonly dropMimeTypes = ["application/vnd.code.tree.jiraissue"];
  readonly dragMimeTypes = ["application/vnd.code.tree.jiraissue"];

  constructor(
    private readonly jiraClient: JiraClient,
    private readonly issueTreeProvider: JiraIssueTreeProvider
  ) {}

  handleDrag(
    source: readonly (JiraIssueTreeItem | JiraStatusGroupTreeItem)[],
    dataTransfer: vscode.DataTransfer,
    _token: vscode.CancellationToken
  ): void {
    // 이슈만 드래그 가능
    const issues = source.filter(
      (item) => item instanceof JiraIssueTreeItem
    ) as JiraIssueTreeItem[];

    if (issues.length > 0) {
      const issueKeys = issues.map((item) => item.issue.key);
      dataTransfer.set(
        "application/vnd.code.tree.jiraissue",
        new vscode.DataTransferItem(issueKeys)
      );
    }
  }

  async handleDrop(
    target: JiraIssueTreeItem | JiraStatusGroupTreeItem | undefined,
    dataTransfer: vscode.DataTransfer,
    _token: vscode.CancellationToken
  ): Promise<void> {
    // 상태 그룹에만 드롭 가능
    if (!(target instanceof JiraStatusGroupTreeItem)) {
      return;
    }

    const transferItem = dataTransfer.get("application/vnd.code.tree.jiraissue");
    if (!transferItem) {
      return;
    }

    const issueKeys = transferItem.value as string[];
    if (!issueKeys || issueKeys.length === 0) {
      return;
    }

    const targetStatus = target.statusName;

    // 각 이슈에 대해 상태 변경 시도
    for (const issueKey of issueKeys) {
      const issue = this.issueTreeProvider.findIssue(issueKey);
      if (!issue) {
        continue;
      }

      // 이미 같은 상태면 스킵
      if (issue.fields.status.name === targetStatus) {
        continue;
      }

      try {
        // 가능한 전환 조회
        const transitions = await this.jiraClient.getTransitions(issueKey);

        // 대상 상태로 전환 가능한 트랜지션 찾기
        const matchingTransition = transitions.find(
          (t) => t.to.name === targetStatus
        );

        if (!matchingTransition) {
          vscode.window.showWarningMessage(
            `${issueKey}을(를) "${targetStatus}" 상태로 직접 변경할 수 없어요. ` +
              `가능한 상태: ${transitions.map((t) => t.to.name).join(", ")}`
          );
          continue;
        }

        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `${issueKey} 상태를 "${targetStatus}"으로 변경 중...`,
          },
          async () => {
            await this.jiraClient.transitionIssue(
              issueKey,
              matchingTransition.id
            );
          }
        );

        vscode.window.showInformationMessage(
          `${issueKey} 이슈 상태가 "${targetStatus}"으로 변경되었어요.`
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        vscode.window.showErrorMessage(
          `${issueKey} 상태 변경 실패: ${message}`
        );
      }
    }

    // 이슈 목록 새로고침
    await this.issueTreeProvider.refresh();
  }
}
