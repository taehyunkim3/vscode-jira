import * as vscode from "vscode";
import {
  JiraConfig,
  JiraIssue,
  JiraSearchResult,
  JiraDocumentNode,
  AgentIssueContext,
  JiraComment,
  JiraTransition,
  JiraTransitionsResult,
} from "./types";

/**
 * Jira REST API 클라이언트
 */
export class JiraClient {
  private config: JiraConfig | null = null;

  constructor() {
    this.loadConfig();
  }

  /**
   * VS Code 설정에서 Jira 설정 로드
   */
  loadConfig(): void {
    const config = vscode.workspace.getConfiguration("jira");
    const baseUrl = config.get<string>("baseUrl", "");
    const email = config.get<string>("email", "");
    const apiToken = config.get<string>("apiToken", "");
    const defaultProject = config.get<string>("defaultProject", "");

    if (baseUrl && email && apiToken) {
      this.config = {
        baseUrl: baseUrl.replace(/\/$/, ""), // 마지막 슬래시 제거
        email,
        apiToken,
        defaultProject,
      };
    } else {
      this.config = null;
    }
  }

  /**
   * 설정이 완료되었는지 확인
   */
  isConfigured(): boolean {
    return this.config !== null;
  }

  /**
   * 현재 설정 반환
   */
  getConfig(): JiraConfig | null {
    return this.config;
  }

  /**
   * Authorization 헤더 생성
   */
  private getAuthHeader(): string {
    if (!this.config) {
      throw new Error("Jira 설정이 완료되지 않았어요.");
    }
    const credentials = Buffer.from(
      `${this.config.email}:${this.config.apiToken}`
    ).toString("base64");
    return `Basic ${credentials}`;
  }

  /**
   * Jira API 요청 수행
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    if (!this.config) {
      throw new Error(
        'Jira 설정이 완료되지 않았어요. "Jira: Configure Connection" 명령을 실행해주세요.'
      );
    }

    const url = `${this.config.baseUrl}/rest/api/3${endpoint}`;
    const headers: Record<string, string> = {
      Authorization: this.getAuthHeader(),
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    const response = await fetch(url, {
      ...options,
      headers: {
        ...headers,
        ...(options.headers as Record<string, string>),
      },
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(
        `Jira API 오류 (${response.status}): ${response.statusText}\n${errorBody}`
      );
    }

    // 응답이 JSON인지 확인
    const contentType = response.headers.get("content-type");
    if (!contentType || !contentType.includes("application/json")) {
      const body = await response.text();
      if (body.trim().startsWith("<")) {
        throw new Error(
          `Jira API 오류: 서버가 JSON 대신 HTML을 반환했어요.\n\n` +
            `가능한 원인:\n` +
            `1. Base URL이 잘못되었어요 (현재: ${this.config.baseUrl})\n` +
            `   올바른 형식: https://your-domain.atlassian.net\n` +
            `2. API 토큰이 잘못되었거나 만료되었어요\n` +
            `3. 이메일 주소가 올바르지 않아요\n\n` +
            `"Jira: Configure Connection" 명령으로 설정을 확인해주세요.`
        );
      }
      throw new Error(
        `예상치 못한 응답 형식: ${contentType}\n${body.substring(0, 200)}`
      );
    }

    return response.json() as Promise<T>;
  }

  /**
   * 이슈 키로 이슈 조회
   */
  async getIssue(issueKey: string): Promise<JiraIssue> {
    const fields = [
      "summary",
      "description",
      "status",
      "priority",
      "issuetype",
      "project",
      "assignee",
      "reporter",
      "created",
      "updated",
      "labels",
      "components",
      "fixVersions",
      "comment",
      "attachment",
      "issuelinks",
      "subtasks",
      "parent",
    ].join(",");

    return this.request<JiraIssue>(
      `/issue/${issueKey}?fields=${fields}&expand=renderedFields`
    );
  }

  /**
   * 현재 사용자에게 할당된 이슈 목록 조회
   */
  async getMyIssues(maxResults = 50): Promise<JiraSearchResult> {
    const jql =
      "assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC";
    return this.searchIssues(jql, maxResults);
  }

  /**
   * JQL로 이슈 검색
   */
  async searchIssues(jql: string, maxResults = 50): Promise<JiraSearchResult> {
    const params = new URLSearchParams({
      jql,
      maxResults: maxResults.toString(),
      fields: "summary,status,priority,issuetype,project,assignee,updated",
    });

    return this.request<JiraSearchResult>(`/search/jql?${params.toString()}`);
  }

  /**
   * 프로젝트의 이슈 목록 조회
   */
  async getProjectIssues(
    projectKey: string,
    maxResults = 50
  ): Promise<JiraSearchResult> {
    const jql = `project = ${projectKey} AND resolution = Unresolved ORDER BY updated DESC`;
    return this.searchIssues(jql, maxResults);
  }

  /**
   * 접근 가능한 프로젝트 목록 조회
   */
  async getProjects(): Promise<{ key: string; name: string }[]> {
    const result = await this.request<{ key: string; name: string }[]>(
      "/project/search?maxResults=100&orderBy=key"
    );
    // API가 values 배열을 반환하는 경우 처리
    if (Array.isArray(result)) {
      return result.map((p) => ({ key: p.key, name: p.name }));
    }
    // paginated 응답 처리
    const paginated = result as unknown as {
      values: { key: string; name: string }[];
    };
    if (paginated.values) {
      return paginated.values.map((p) => ({ key: p.key, name: p.name }));
    }
    return [];
  }

  /**
   * 프로젝트의 할당 가능한 사용자 목록 조회
   */
  async getProjectUsers(
    projectKey: string
  ): Promise<{ accountId: string; displayName: string }[]> {
    try {
      // 프로젝트가 있으면 할당 가능한 사용자 조회
      if (projectKey) {
        const result = await this.request<
          { accountId: string; displayName: string }[]
        >(`/user/assignable/search?project=${projectKey}&maxResults=1000`);
        return result
          .filter((u) => u.displayName)
          .map((u) => ({
            accountId: u.accountId,
            displayName: u.displayName,
          }));
      }

      // 프로젝트가 없으면 전체 사용자 검색
      const result = await this.request<
        { accountId: string; displayName: string }[]
      >(`/users/search?maxResults=1000`);
      return result
        .filter((u) => u.displayName)
        .map((u) => ({
          accountId: u.accountId,
          displayName: u.displayName,
        }));
    } catch {
      // 사용자 검색 API 실패시 빈 배열 반환
      return [];
    }
  }

  /**
   * 이슈에 가능한 상태 전환(Transition) 목록 조회
   */
  async getTransitions(issueKey: string): Promise<JiraTransition[]> {
    const result = await this.request<JiraTransitionsResult>(
      `/issue/${issueKey}/transitions`
    );
    return result.transitions;
  }

  /**
   * 이슈 상태 변경 (Transition 수행)
   */
  async transitionIssue(issueKey: string, transitionId: string): Promise<void> {
    await this.request(`/issue/${issueKey}/transitions`, {
      method: "POST",
      body: JSON.stringify({
        transition: {
          id: transitionId,
        },
      }),
    });
  }

  /**
   * 프로젝트의 이슈 타입 목록 조회
   */
  async getIssueTypes(
    projectKey: string
  ): Promise<{ id: string; name: string; subtask: boolean }[]> {
    const result = await this.request<{
      issueTypes: { id: string; name: string; subtask: boolean }[];
    }>(`/project/${projectKey}`);
    return result.issueTypes || [];
  }

  /**
   * 프로젝트의 레이블 목록 조회
   */
  async getLabels(projectKey?: string): Promise<string[]> {
    try {
      const result = await this.request<{ values: string[] }>(
        `/label?maxResults=100`
      );
      return result.values || [];
    } catch {
      return [];
    }
  }

  /**
   * 이슈 링크 타입 목록 조회
   */
  async getIssueLinkTypes(): Promise<
    { id: string; name: string; inward: string; outward: string }[]
  > {
    const result = await this.request<{
      issueLinkTypes: {
        id: string;
        name: string;
        inward: string;
        outward: string;
      }[];
    }>(`/issueLinkType`);
    return result.issueLinkTypes || [];
  }

  /**
   * 이슈 생성
   */
  async createIssue(params: {
    projectKey: string;
    summary: string;
    description?: string;
    issueTypeId: string;
    assigneeAccountId?: string;
    labels?: string[];
  }): Promise<{ id: string; key: string }> {
    const fields: Record<string, unknown> = {
      project: { key: params.projectKey },
      summary: params.summary,
      issuetype: { id: params.issueTypeId },
    };

    if (params.description) {
      // ADF 형식으로 description 설정
      fields.description = {
        version: 1,
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: params.description,
              },
            ],
          },
        ],
      };
    }

    if (params.assigneeAccountId) {
      fields.assignee = { accountId: params.assigneeAccountId };
    }

    if (params.labels && params.labels.length > 0) {
      fields.labels = params.labels;
    }

    return this.request<{ id: string; key: string }>("/issue", {
      method: "POST",
      body: JSON.stringify({ fields }),
    });
  }

  /**
   * 이슈 수정
   */
  async updateIssue(
    issueKey: string,
    params: {
      summary?: string;
      description?: string;
      assigneeAccountId?: string | null;
      labels?: string[];
    }
  ): Promise<void> {
    const fields: Record<string, unknown> = {};

    if (params.summary !== undefined) {
      fields.summary = params.summary;
    }

    if (params.description !== undefined) {
      fields.description = {
        version: 1,
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: params.description,
              },
            ],
          },
        ],
      };
    }

    if (params.assigneeAccountId !== undefined) {
      fields.assignee = params.assigneeAccountId
        ? { accountId: params.assigneeAccountId }
        : null;
    }

    if (params.labels !== undefined) {
      fields.labels = params.labels;
    }

    await this.request(`/issue/${issueKey}`, {
      method: "PUT",
      body: JSON.stringify({ fields }),
    });
  }

  /**
   * 이슈 연결 추가
   */
  async addIssueLink(params: {
    linkTypeId: string;
    inwardIssueKey: string;
    outwardIssueKey: string;
  }): Promise<void> {
    await this.request("/issueLink", {
      method: "POST",
      body: JSON.stringify({
        type: { id: params.linkTypeId },
        inwardIssue: { key: params.inwardIssueKey },
        outwardIssue: { key: params.outwardIssueKey },
      }),
    });
  }

  /**
   * 이슈 연결 삭제
   */
  async deleteIssueLink(linkId: string): Promise<void> {
    await this.request(`/issueLink/${linkId}`, {
      method: "DELETE",
    });
  }

  /**
   * 이슈에 첨부파일 추가
   */
  async addAttachment(issueKey: string, file: Buffer, filename: string): Promise<void> {
    if (!this.config) {
      throw new Error("Jira 설정이 완료되지 않았어요.");
    }

    const formData = new FormData();
    formData.append("file", new Blob([file]), filename);

    const url = `${this.config.baseUrl}/rest/api/3/issue/${issueKey}/attachments`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: this.getAuthHeader(),
        "X-Atlassian-Token": "no-check",
      },
      body: formData,
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(
        `첨부파일 업로드 실패 (${response.status}): ${errorBody}`
      );
    }
  }

  /**
   * 이슈에 댓글 추가
   */
  async addComment(issueKey: string, body: string): Promise<void> {
    // Atlassian Document Format (ADF)으로 댓글 작성
    const adfBody = {
      version: 1,
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: body,
            },
          ],
        },
      ],
    };

    await this.request(`/issue/${issueKey}/comment`, {
      method: "POST",
      body: JSON.stringify({
        body: adfBody,
      }),
    });
  }

  /**
   * Atlassian Document Format (ADF)을 일반 텍스트로 변환
   */
  convertAdfToText(node: JiraDocumentNode | string | null): string {
    if (!node) {
      return "";
    }

    if (typeof node === "string") {
      return node;
    }

    if (node.type === "media") {
      const id = node.attrs?.id || "";
      const alt = node.attrs?.alt || "";
      if (id || alt) {
        return `\n{{MEDIA:${id}|${alt}}}\n`;
      }
    }

    let text = "";

    if (node.text) {
      text += node.text;
    }

    if (node.content) {
      for (const child of node.content) {
        const childText = this.convertAdfToText(child);

        if (node.type === "paragraph" || node.type === "heading") {
          text += childText + "\n";
        } else if (node.type === "bulletList" || node.type === "orderedList") {
          text += childText;
        } else if (node.type === "listItem") {
          text += "• " + childText + "\n";
        } else if (node.type === "codeBlock") {
          text += "```\n" + childText + "```\n";
        } else if (node.type === "blockquote") {
          text += "> " + childText + "\n";
        } else {
          text += childText;
        }
      }
    }

    return text;
  }

  /**
   * 코멘트를 텍스트로 변환
   */
  private formatComment(comment: JiraComment): string {
    const body = this.convertAdfToText(comment.body);
    const date = new Date(comment.created).toLocaleString("ko-KR");
    return `[${comment.author.displayName} - ${date}]\n${body}`;
  }

  /**
   * 이슈를 AI 에이전트용 컨텍스트로 변환
   */
  /**
   * 첨부파일(이미지) 다운로드 및 Base64 변환
   */
  /**
   * 첨부파일(이미지) 다운로드 및 Base64 변환
   */
  public async downloadAttachment(url: string): Promise<string> {
    const response = await fetch(url, {
      headers: {
        Authorization: this.getAuthHeader(),
      },
    });
    const buffer = await response.arrayBuffer();
    return Buffer.from(buffer).toString("base64");
  }

  /**
   * 이슈를 AI 에이전트용 컨텍스트로 변환
   */
  async convertToAgentContext(issue: JiraIssue): Promise<AgentIssueContext> {
    const fields = issue.fields;

    // 설명 텍스트 추출
    const description = this.convertAdfToText(fields.description);

    // 코멘트 텍스트 추출
    const comments = (fields.comment?.comments || []).map((c) =>
      this.formatComment(c)
    );

    // 연결된 이슈 정보
    const linkedIssues = (fields.issuelinks || [])
      .map((link) => {
        if (link.inwardIssue) {
          return `${link.type.inward}: ${link.inwardIssue.key} - ${link.inwardIssue.fields.summary}`;
        }
        if (link.outwardIssue) {
          return `${link.type.outward}: ${link.outwardIssue.key} - ${link.outwardIssue.fields.summary}`;
        }
        return "";
      })
      .filter(Boolean);

    // 연결된 이슈 상세 데이터
    const linkedIssuesData = (fields.issuelinks || [])
      .map((link) => {
        if (link.inwardIssue) {
          return {
            linkId: link.id,
            direction: "inward" as const,
            linkType: link.type.inward,
            issueKey: link.inwardIssue.key,
            summary: link.inwardIssue.fields.summary,
            status: link.inwardIssue.fields.status.name,
          };
        }
        if (link.outwardIssue) {
          return {
            linkId: link.id,
            direction: "outward" as const,
            linkType: link.type.outward,
            issueKey: link.outwardIssue.key,
            summary: link.outwardIssue.fields.summary,
            status: link.outwardIssue.fields.status.name,
          };
        }
        return null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    // 서브태스크 정보
    const subtasks = (fields.subtasks || []).map(
      (st) => `${st.key}: ${st.fields.summary} [${st.fields.status.name}]`
    );

    // 서브태스크 상세 데이터
    const subtasksData = (fields.subtasks || []).map((st) => ({
      key: st.key,
      summary: st.fields.summary,
      status: st.fields.status.name,
    }));

    // Acceptance Criteria 추출 시도 (커스텀 필드에서)
    let acceptanceCriteria = "";
    for (const key of Object.keys(fields)) {
      if (key.startsWith("customfield_")) {
        const value = fields[key];
        if (
          typeof value === "string" &&
          value.toLowerCase().includes("acceptance")
        ) {
          acceptanceCriteria = value;
          break;
        }
        if (value && typeof value === "object" && "content" in value) {
          const text = this.convertAdfToText(value as JiraDocumentNode);
          if (
            text.toLowerCase().includes("acceptance") ||
            text.toLowerCase().includes("기준")
          ) {
            acceptanceCriteria = text;
          }
        }
      }
    }

    return {
      issueKey: issue.key,
      issueUrl: `${this.config?.baseUrl}/browse/${issue.key}`,
      title: fields.summary,
      description,
      descriptionHtml: issue.renderedFields?.description,
      type: fields.issuetype.name,
      status: fields.status.name,
      priority: fields.priority?.name || "None",
      assignee: fields.assignee?.displayName || "Unassigned",
      assigneeAccountId: fields.assignee?.accountId,
      reporter: fields.reporter?.displayName || "Unknown",
      labels: fields.labels || [],
      components: (fields.components || []).map((c) => c.name),
      comments,
      linkedIssues,
      linkedIssuesData,
      subtasks,
      subtasksData,
      acceptanceCriteria,
      attachments: (fields.attachment || []).map((att) => {
        // 이미지 로딩은 비동기로 처리 (UI 렌더링 후)
        return {
          id: att.id,
          filename: att.filename,
          url: att.content,
          mimeType: att.mimeType,
          thumbnailUrl: (att as any).thumbnail,
        };
      }),
    };
  }

  /**
   * AI 에이전트가 읽기 좋은 마크다운 형식으로 변환
   */
  formatForAgent(context: AgentIssueContext): string {
    const sections: string[] = [];

    sections.push(`# ${context.issueKey}: ${context.title}`);
    sections.push("");
    sections.push(`🔗 **URL**: ${context.issueUrl}`);
    sections.push(`📋 **Type**: ${context.type}`);
    sections.push(`📊 **Status**: ${context.status}`);
    sections.push(`⚡ **Priority**: ${context.priority}`);
    sections.push(`👤 **Assignee**: ${context.assignee}`);
    sections.push(`📝 **Reporter**: ${context.reporter}`);

    if (context.labels.length > 0) {
      sections.push(`🏷️ **Labels**: ${context.labels.join(", ")}`);
    }

    if (context.components.length > 0) {
      sections.push(`🧩 **Components**: ${context.components.join(", ")}`);
    }

    sections.push("");
    sections.push("## Description");
    sections.push("");
    sections.push(context.description || "_No description provided_");

    if (context.acceptanceCriteria) {
      sections.push("");
      sections.push("## Acceptance Criteria");
      sections.push("");
      sections.push(context.acceptanceCriteria);
    }

    if (context.subtasks.length > 0) {
      sections.push("");
      sections.push("## Subtasks");
      sections.push("");
      for (const st of context.subtasks) {
        sections.push(`- ${st}`);
      }
    }

    if (context.linkedIssues.length > 0) {
      sections.push("");
      sections.push("## Linked Issues");
      sections.push("");
      for (const li of context.linkedIssues) {
        sections.push(`- ${li}`);
      }
    }

    if (context.comments.length > 0) {
      sections.push("");
      sections.push("## Comments");
      sections.push("");
      for (const comment of context.comments) {
        sections.push(comment);
        sections.push("---");
      }
    }

    sections.push("");
    sections.push("---");
    sections.push("");
    sections.push(
      "> 💡 **AI Agent Instructions**: 위 Jira 이슈 내용을 바탕으로 필요한 코드 수정을 진행해주세요. " +
        "Description과 Acceptance Criteria를 주의 깊게 확인하고, 관련 파일을 찾아 수정해주세요."
    );

    return sections.join("\n");
  }
}
