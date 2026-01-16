/**
 * Jira API 관련 타입 정의
 */

export interface JiraUser {
  accountId: string;
  displayName: string;
  emailAddress?: string;
  avatarUrls?: {
    "48x48": string;
    "24x24": string;
    "16x16": string;
    "32x32": string;
  };
}

export interface JiraStatus {
  id: string;
  name: string;
  statusCategory: {
    id: number;
    key: string;
    name: string;
  };
}

export interface JiraPriority {
  id: string;
  name: string;
  iconUrl?: string;
}

export interface JiraIssueType {
  id: string;
  name: string;
  description?: string;
  iconUrl?: string;
  subtask: boolean;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
  avatarUrls?: {
    "48x48": string;
  };
}

export interface JiraComment {
  id: string;
  author: JiraUser;
  body: string | JiraDocumentNode;
  created: string;
  updated: string;
}

export interface JiraDocumentNode {
  type: string;
  content?: JiraDocumentNode[];
  text?: string;
  marks?: { type: string }[];
  attrs?: Record<string, unknown>;
}

export interface JiraAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  created: string;
  author: JiraUser;
  content: string;
}

export interface JiraIssueLink {
  id: string;
  type: {
    id: string;
    name: string;
    inward: string;
    outward: string;
  };
  inwardIssue?: JiraLinkedIssue;
  outwardIssue?: JiraLinkedIssue;
}

export interface JiraLinkedIssue {
  id: string;
  key: string;
  fields: {
    summary: string;
    status: JiraStatus;
    issuetype: JiraIssueType;
  };
}

export interface JiraSubtask {
  id: string;
  key: string;
  fields: {
    summary: string;
    status: JiraStatus;
    issuetype: JiraIssueType;
  };
}

export interface JiraIssueFields {
  summary: string;
  description: string | JiraDocumentNode | null;
  status: JiraStatus;
  priority?: JiraPriority;
  issuetype: JiraIssueType;
  project: JiraProject;
  assignee?: JiraUser | null;
  reporter?: JiraUser;
  created: string;
  updated: string;
  labels?: string[];
  components?: { id: string; name: string }[];
  fixVersions?: { id: string; name: string }[];
  comment?: {
    comments: JiraComment[];
    total: number;
  };
  attachment?: JiraAttachment[];
  issuelinks?: JiraIssueLink[];
  subtasks?: JiraSubtask[];
  parent?: {
    id: string;
    key: string;
    fields: {
      summary: string;
      status: JiraStatus;
      issuetype: JiraIssueType;
    };
  };
  // 커스텀 필드를 위한 인덱스 시그니처
  [key: string]: unknown;
}

export interface JiraIssue {
  id: string;
  key: string;
  self: string;
  fields: JiraIssueFields;
  renderedFields?: {
    description?: string;
  };
}

export interface JiraSearchResult {
  expand?: string;
  startAt: number;
  maxResults: number;
  total: number;
  issues: JiraIssue[];
}

/**
 * Jira 이슈 상태 전환 (Transition)
 */
export interface JiraTransition {
  id: string;
  name: string;
  to: JiraStatus;
}

export interface JiraTransitionsResult {
  transitions: JiraTransition[];
}

export interface JiraConfig {
  baseUrl: string;
  email: string;
  apiToken: string;
  defaultProject?: string;
}

/**
 * AI 에이전트에게 전달할 이슈 요약 형식
 */
export interface AgentIssueContext {
  issueKey: string;
  issueUrl: string;
  title: string;
  description: string;
  descriptionHtml?: string; // 렌더링된 HTML (본문 이미지 포함)
  type: string;
  status: string;
  priority: string;
  assignee: string;
  assigneeAccountId?: string;
  reporter: string;
  labels: string[];
  components: string[];
  comments: string[];
  linkedIssues: string[];
  linkedIssuesData: {
    linkId: string;
    direction: "inward" | "outward";
    linkType: string;
    issueKey: string;
    summary: string;
    status: string;
  }[];
  subtasks: string[];
  subtasksData: {
    key: string;
    summary: string;
    status: string;
  }[];
  acceptanceCriteria?: string;
  technicalDetails?: string;
  attachments: {
    id: string; // 이미지 매칭용 ID
    filename: string;
    url: string; // 원본 링크
    src?: string; // 이미지 표시용 (Data URI)
    mimeType: string;
    thumbnailUrl?: string;
  }[];
}
