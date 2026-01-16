import * as vscode from "vscode";
import { JiraClient } from "../jira/client";
import { JiraIssueTreeProvider, JiraIssueTreeItem } from "../views/issueTreeProvider";
import { IssueDetailPanel } from "../views/issueDetailPanel";
import { IssueFormPanel } from "../views/issueFormPanel";

/**
 * 모든 커맨드 등록
 */
export function registerCommands(
  context: vscode.ExtensionContext,
  jiraClient: JiraClient,
  issueTreeProvider: JiraIssueTreeProvider
): void {
  // Jira 설정 커맨드
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.configure", async () => {
      const config = vscode.workspace.getConfiguration("jira");

      const baseUrl = await vscode.window.showInputBox({
        prompt: "Jira 인스턴스 URL을 입력하세요",
        placeHolder: "https://your-domain.atlassian.net",
        value: config.get("baseUrl", ""),
      });

      if (baseUrl === undefined) {
        return;
      }

      const email = await vscode.window.showInputBox({
        prompt: "Jira 로그인 이메일을 입력하세요",
        placeHolder: "your-email@example.com",
        value: config.get("email", ""),
      });

      if (email === undefined) {
        return;
      }

      const apiToken = await vscode.window.showInputBox({
        prompt:
          "Jira API 토큰을 입력하세요 (https://id.atlassian.com/manage-profile/security/api-tokens)",
        password: true,
        value: config.get("apiToken", ""),
      });

      if (apiToken === undefined) {
        return;
      }

      const defaultProject = await vscode.window.showInputBox({
        prompt: "기본 프로젝트 키를 입력하세요 (선택사항)",
        placeHolder: "PROJ",
        value: config.get("defaultProject", ""),
      });

      // 설정 저장
      await config.update(
        "baseUrl",
        baseUrl,
        vscode.ConfigurationTarget.Global
      );
      await config.update("email", email, vscode.ConfigurationTarget.Global);
      await config.update(
        "apiToken",
        apiToken,
        vscode.ConfigurationTarget.Global
      );
      if (defaultProject) {
        await config.update(
          "defaultProject",
          defaultProject,
          vscode.ConfigurationTarget.Global
        );
      }

      // 클라이언트 설정 다시 로드
      jiraClient.loadConfig();

      vscode.window.showInformationMessage("Jira 설정이 완료되었어요!");

      // 이슈 목록 새로고침
      await issueTreeProvider.refresh();
    })
  );

  // 이슈 ID로 가져오기 커맨드
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.fetchIssueById", async () => {
      if (!jiraClient.isConfigured()) {
        const action = await vscode.window.showWarningMessage(
          "Jira 설정이 필요해요.",
          "설정하기"
        );
        if (action === "설정하기") {
          await vscode.commands.executeCommand("jira.configure");
        }
        return;
      }

      const issueKey = await vscode.window.showInputBox({
        prompt: "이슈 키를 입력하세요 (예: PROJ-123)",
        placeHolder: "PROJ-123",
      });

      if (!issueKey) {
        return;
      }

      await vscode.commands.executeCommand("jira.showIssueDetail", issueKey);
    })
  );

  // 이슈 가져오기 (Quick Pick)
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.fetchIssue", async () => {
      if (!jiraClient.isConfigured()) {
        const action = await vscode.window.showWarningMessage(
          "Jira 설정이 필요해요.",
          "설정하기"
        );
        if (action === "설정하기") {
          await vscode.commands.executeCommand("jira.configure");
        }
        return;
      }

      const quickPick = vscode.window.createQuickPick();
      quickPick.placeholder = "이슈를 검색하세요 (JQL 또는 이슈 키)";
      quickPick.matchOnDescription = true;
      quickPick.matchOnDetail = true;

      // 초기 목록 로드 (내 이슈)
      quickPick.busy = true;
      try {
        const result = await jiraClient.getMyIssues(20);
        quickPick.items = result.issues.map((issue) => ({
          label: issue.key,
          description: issue.fields.summary,
          detail: `${issue.fields.issuetype.name} | ${
            issue.fields.status.name
          } | ${issue.fields.priority?.name || "No Priority"}`,
        }));
      } catch {
        vscode.window.showErrorMessage("이슈 목록을 불러오는데 실패했어요.");
      }
      quickPick.busy = false;

      quickPick.onDidAccept(async () => {
        const selected = quickPick.selectedItems[0];
        if (selected) {
          quickPick.hide();
          await vscode.commands.executeCommand(
            "jira.showIssueDetail",
            selected.label
          );
        }
      });

      quickPick.show();
    })
  );

  // 이슈 상세 보기
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jira.showIssueDetail",
      async (issueKey: string) => {
        const panel = IssueDetailPanel.createOrShow(
          context.extensionUri,
          jiraClient
        );
        await panel.showIssue(issueKey);
      }
    )
  );

  // AI 에이전트용 복사
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jira.copyIssueForAgent",
      async (item?: { issue?: { key: string } }) => {
        if (!jiraClient.isConfigured()) {
          vscode.window.showWarningMessage("Jira 설정이 필요해요.");
          return;
        }

        let issueKey: string | undefined;

        if (item?.issue) {
          issueKey = item.issue.key;
        } else {
          issueKey = await vscode.window.showInputBox({
            prompt: "복사할 이슈 키를 입력하세요",
            placeHolder: "PROJ-123",
          });
        }

        if (!issueKey) {
          return;
        }

        try {
          vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `${issueKey} 이슈 내용을 가져오는 중...`,
            },
            async () => {
              const issue = await jiraClient.getIssue(issueKey);
              const context = await jiraClient.convertToAgentContext(issue);
              const formatted = jiraClient.formatForAgent(context);
              await vscode.env.clipboard.writeText(formatted);
              vscode.window.showInformationMessage(
                `${issueKey} 이슈 내용이 클립보드에 복사되었어요! AI 채팅에 붙여넣기 해주세요.`
              );
            }
          );
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Unknown error";
          vscode.window.showErrorMessage(
            `이슈를 가져오는데 실패했어요: ${message}`
          );
        }
      }
    )
  );

  // 내 이슈 목록
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.listMyIssues", async () => {
      await issueTreeProvider.refresh();
    })
  );

  // 이슈 목록 새로고침
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.refreshIssues", async () => {
      await issueTreeProvider.refresh();
    })
  );

  // AI 에이전트에게 이슈 전송
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jira.sendToAgent",
      async (item?: { issue?: { key: string } }) => {
        if (!jiraClient.isConfigured()) {
          vscode.window.showWarningMessage("Jira 설정이 필요해요.");
          return;
        }

        let issueKey: string | undefined;

        if (item?.issue) {
          issueKey = item.issue.key;
        } else {
          issueKey = await vscode.window.showInputBox({
            prompt: "AI 에이전트에게 보낼 이슈 키를 입력하세요",
            placeHolder: "PROJ-123",
          });
        }

        if (!issueKey) {
          return;
        }

        try {
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `${issueKey} 이슈를 AI 에이전트에게 전송 중...`,
            },
            async () => {
              const issue = await jiraClient.getIssue(issueKey);
              const agentContext = await jiraClient.convertToAgentContext(
                issue
              );
              const formatted = jiraClient.formatForAgent(agentContext);

              // 프롬프트 메시지 구성
              const prompt = `다음 Jira 이슈를 분석하고, 필요한 코드 수정을 진행해주세요.
작업이 완료되면 변경된 파일을 스테이징(git add)하고, 이슈 내용을 바탕으로 다음 형식에 맞춰 커밋 메시지를 제안해주세요 (실제 git commit은 하지 마세요):

<commit_format>
type: ${issueKey} 이슈 요약

- 상세 변경 내용 1
- 상세 변경 내용 2
- 상세 변경 내용 3
</commit_format>
(type은 feat, fix, chore, refactor, docs, style, test 중 적절한 것을 선택하세요.)

이슈 내용:
${formatted}`;

              // 먼저 클립보드에 복사 (가장 확실한 방법)
              await vscode.env.clipboard.writeText(prompt);

              // 채팅 명령어 시도 리스트 (우선순비: Gemini -> Cursor -> VS Code)
              // Antigravity (Gemini): Cmd+Shift+L -> gemini.openChat, google.gemini.chat.open
              // Cursor: Cmd+T -> cursorAI.chat.newChat, aichat.newchataction
              const chatCommands = [
                "gemini.openChat", // Antigravity / Gemini
                "google.gemini.chat.open", // Antigravity Alternative
                "cursorAI.chat.newChat", // Cursor New Chat
                "aichat.newchataction", // Cursor Alternative
                "aipopup.action.modal.generate", // Cursor Cmd+K
                "workbench.panel.chat.view.copilot.focus", // Copilot
                "workbench.action.chat.open", // VS Code Default
              ];

              let chatOpened = false;
              for (const cmd of chatCommands) {
                try {
                  // 일부 명령어는 인자를 받을 수 있으므로 query 전달 시도
                  if (cmd === "workbench.action.chat.open") {
                    await vscode.commands.executeCommand(cmd, {
                      query: prompt,
                    });
                  } else {
                    await vscode.commands.executeCommand(cmd);
                  }
                  chatOpened = true;
                  break;
                } catch {
                  // 해당 명령어가 없거나 실패하면 다음 시도
                  continue;
                }
              }

              if (chatOpened) {
                vscode.window.showInformationMessage(
                  `${issueKey} 이슈가 복사되었어요! 채팅창에 붙여넣기(Cmd+V) 해주세요.`
                );
              } else {
                vscode.window
                  .showInformationMessage(
                    `${issueKey} 이슈가 클립보드에 복사되었어요! 채팅창을 열고 붙여넣기 해주세요.`,
                    "채팅 열기"
                  )
                  .then((action) => {
                    if (action === "채팅 열기") {
                      vscode.commands.executeCommand(
                        "workbench.action.chat.open"
                      );
                    }
                  });
              }
            }
          );
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Unknown error";
          vscode.window.showErrorMessage(
            `이슈를 가져오는데 실패했어요: ${message}`
          );
        }
      }
    )
  );

  // 상태별 필터링
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.filterByStatus", async () => {
      const statuses = issueTreeProvider.getAvailableStatuses();

      if (statuses.length === 0) {
        vscode.window.showWarningMessage(
          "필터링할 이슈가 없어요. 먼저 이슈 목록을 불러와주세요."
        );
        return;
      }

      const currentFilters = issueTreeProvider.getStatusFilters();
      const items = statuses.map((status) => ({
        label: status,
        picked: currentFilters.includes(status),
      }));

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: "필터링할 상태를 선택하세요 (다중 선택 가능)",
        canPickMany: true,
      });

      if (selected !== undefined) {
        // 선택된 항목이 없으면(빈 배열) 전체 보기로 간주
        const selectedStatuses = selected.map((item) => item.label);
        issueTreeProvider.setStatusFilters(selectedStatuses);

        // 필터 활성화 상태 context 업데이트
        await vscode.commands.executeCommand(
          "setContext",
          "jira.filterActive",
          selectedStatuses.length > 0
        );

        if (selectedStatuses.length > 0) {
          vscode.window.showInformationMessage(
            `${selectedStatuses.length}개 상태로 필터링되었어요.`
          );
        } else {
          vscode.window.showInformationMessage("전체 상태를 표시해요.");
        }
      }
    })
  );

  // 필터 해제
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.clearFilter", async () => {
      issueTreeProvider.setStatusFilters([]);
      await vscode.commands.executeCommand(
        "setContext",
        "jira.filterActive",
        false
      );
      vscode.window.showInformationMessage("필터가 해제되었어요.");
    })
  );

  // 프로젝트별 필터링
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.filterByProject", async () => {
      if (!jiraClient.isConfigured()) {
        vscode.window.showWarningMessage("Jira 설정이 필요해요.");
        return;
      }

      try {
        const projects = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "프로젝트 목록을 불러오는 중...",
          },
          async () => {
            return await jiraClient.getProjects();
          }
        );

        if (projects.length === 0) {
          vscode.window.showWarningMessage("접근 가능한 프로젝트가 없어요.");
          return;
        }

        const currentProject = issueTreeProvider.getProjectFilter();
        const items = [
          {
            label: "$(circle-slash) 전체 프로젝트",
            description: currentProject ? "" : "(현재)",
            projectKey: null as string | null,
          },
          ...projects.map((project) => ({
            label: `$(folder) ${project.key}`,
            description:
              project.name + (currentProject === project.key ? " (현재)" : ""),
            projectKey: project.key as string | null,
          })),
        ];

        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: "프로젝트를 선택하세요",
        });

        if (selected) {
          issueTreeProvider.setProjectFilter(selected.projectKey);
          await issueTreeProvider.refresh();
          if (selected.projectKey) {
            vscode.window.showInformationMessage(
              `프로젝트 "${selected.projectKey}"로 필터링되었어요.`
            );
          } else {
            vscode.window.showInformationMessage("전체 프로젝트를 표시해요.");
          }
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown error";
        vscode.window.showErrorMessage(
          `프로젝트 목록을 불러오는데 실패했어요: ${message}`
        );
      }
    })
  );

  // 상태 변경
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jira.changeStatus",
      async (item?: JiraIssueTreeItem) => {
        if (!jiraClient.isConfigured()) {
          vscode.window.showWarningMessage("Jira 설정이 필요해요.");
          return;
        }

        let issueKey: string | undefined;

        if (item?.issue) {
          issueKey = item.issue.key;
        } else {
          issueKey = await vscode.window.showInputBox({
            prompt: "상태를 변경할 이슈 키를 입력하세요",
            placeHolder: "PROJ-123",
          });
        }

        if (!issueKey) {
          return;
        }

        try {
          const transitions = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `${issueKey} 이슈의 상태 전환 옵션을 불러오는 중...`,
            },
            async () => {
              return await jiraClient.getTransitions(issueKey);
            }
          );

          if (transitions.length === 0) {
            vscode.window.showWarningMessage(
              `${issueKey} 이슈에 대해 가능한 상태 전환이 없어요.`
            );
            return;
          }

          const items = transitions.map((transition) => ({
            label: `$(arrow-right) ${transition.name}`,
            description: `→ ${transition.to.name}`,
            transition,
          }));

          const selected = await vscode.window.showQuickPick(items, {
            placeHolder: `${issueKey} 이슈의 상태를 변경할 전환을 선택하세요`,
          });

          if (!selected) {
            return;
          }

          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `${issueKey} 상태를 "${selected.transition.to.name}"으로 변경 중...`,
            },
            async () => {
              await jiraClient.transitionIssue(issueKey, selected.transition.id);
            }
          );

          vscode.window.showInformationMessage(
            `${issueKey} 이슈 상태가 "${selected.transition.to.name}"으로 변경되었어요.`
          );

          // 이슈 목록 새로고침
          await issueTreeProvider.refresh();
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Unknown error";
          vscode.window.showErrorMessage(
            `상태 변경에 실패했어요: ${message}`
          );
        }
      }
    )
  );

  // 이슈 생성
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.createIssue", async () => {
      if (!jiraClient.isConfigured()) {
        vscode.window.showWarningMessage("Jira 설정이 필요해요.");
        return;
      }

      const defaultProject = issueTreeProvider.getProjectFilter() || undefined;
      await IssueFormPanel.showCreateForm(
        context.extensionUri,
        jiraClient,
        defaultProject,
        () => issueTreeProvider.refresh()
      );
    })
  );

  // 이슈 수정
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jira.editIssue",
      async (item?: JiraIssueTreeItem | { issue?: { key: string } }) => {
        if (!jiraClient.isConfigured()) {
          vscode.window.showWarningMessage("Jira 설정이 필요해요.");
          return;
        }

        let issueKey: string | undefined;

        if (item && "issue" in item && item.issue) {
          issueKey = item.issue.key;
        } else {
          issueKey = await vscode.window.showInputBox({
            prompt: "수정할 이슈 키를 입력하세요",
            placeHolder: "PROJ-123",
          });
        }

        if (!issueKey) {
          return;
        }

        await IssueFormPanel.showEditForm(
          context.extensionUri,
          jiraClient,
          issueKey,
          () => issueTreeProvider.refresh()
        );
      }
    )
  );

  // 이슈 연결 추가
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jira.addIssueLink",
      async (item?: JiraIssueTreeItem | { issue?: { key: string } }) => {
        if (!jiraClient.isConfigured()) {
          vscode.window.showWarningMessage("Jira 설정이 필요해요.");
          return;
        }

        let issueKey: string | undefined;

        if (item && "issue" in item && item.issue) {
          issueKey = item.issue.key;
        } else {
          issueKey = await vscode.window.showInputBox({
            prompt: "연결을 추가할 이슈 키를 입력하세요",
            placeHolder: "PROJ-123",
          });
        }

        if (!issueKey) {
          return;
        }

        try {
          // 1. 링크 타입 선택
          const linkTypes = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: "링크 타입을 불러오는 중...",
            },
            async () => jiraClient.getIssueLinkTypes()
          );

          if (linkTypes.length === 0) {
            vscode.window.showWarningMessage("사용 가능한 링크 타입이 없어요.");
            return;
          }

          // 링크 타입과 방향 선택
          type LinkOption = {
            label: string;
            linkTypeId: string;
            direction: "inward" | "outward";
          };
          const linkOptions: LinkOption[] = [];
          for (const lt of linkTypes) {
            linkOptions.push({
              label: `${lt.outward} (이 이슈가 다른 이슈를...)`,
              linkTypeId: lt.id,
              direction: "outward",
            });
            linkOptions.push({
              label: `${lt.inward} (다른 이슈가 이 이슈를...)`,
              linkTypeId: lt.id,
              direction: "inward",
            });
          }

          const selectedLinkType = await vscode.window.showQuickPick(linkOptions, {
            placeHolder: "연결 유형을 선택하세요",
          });

          if (!selectedLinkType) {
            return;
          }

          // 2. 연결할 이슈 키 입력
          const targetIssueKey = await vscode.window.showInputBox({
            prompt: "연결할 이슈 키를 입력하세요",
            placeHolder: "PROJ-456",
            validateInput: (value) => {
              if (!value.trim()) {
                return "이슈 키를 입력해주세요";
              }
              if (value.toUpperCase() === issueKey.toUpperCase()) {
                return "같은 이슈는 연결할 수 없어요";
              }
              return null;
            },
          });

          if (!targetIssueKey) {
            return;
          }

          // 3. 연결 생성
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: "이슈를 연결하는 중...",
            },
            async () => {
              if (selectedLinkType.direction === "outward") {
                await jiraClient.addIssueLink({
                  linkTypeId: selectedLinkType.linkTypeId,
                  outwardIssueKey: issueKey,
                  inwardIssueKey: targetIssueKey.toUpperCase(),
                });
              } else {
                await jiraClient.addIssueLink({
                  linkTypeId: selectedLinkType.linkTypeId,
                  inwardIssueKey: issueKey,
                  outwardIssueKey: targetIssueKey.toUpperCase(),
                });
              }
            }
          );

          vscode.window.showInformationMessage(
            `${issueKey}와 ${targetIssueKey.toUpperCase()}가 연결되었어요!`
          );

          // 이슈 목록 새로고침
          await issueTreeProvider.refresh();
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Unknown error";
          vscode.window.showErrorMessage(`이슈 연결 실패: ${message}`);
        }
      }
    )
  );

  // 담당자별 필터링
  context.subscriptions.push(
    vscode.commands.registerCommand("jira.filterByAssignee", async () => {
      if (!jiraClient.isConfigured()) {
        vscode.window.showWarningMessage("Jira 설정이 필요해요.");
        return;
      }

      const currentFilter = issueTreeProvider.getAssigneeFilter();
      const currentLabel = issueTreeProvider.getAssigneeFilterLabel();

      type AssigneeItem = {
        label: string;
        description: string;
        value:
          | "mine"
          | "unassigned"
          | "mine+unassigned"
          | "all"
          | "select"
          | { accountId: string; displayName: string };
      };

      const items: AssigneeItem[] = [
        {
          label: "$(account) 내 이슈",
          description: currentFilter === "mine" ? "(현재)" : "",
          value: "mine",
        },
        {
          label: "$(question) 담당자 없음",
          description: currentFilter === "unassigned" ? "(현재)" : "",
          value: "unassigned",
        },
        {
          label: "$(organization) 내 이슈 + 담당자 없음",
          description: currentFilter === "mine+unassigned" ? "(현재)" : "",
          value: "mine+unassigned",
        },
        {
          label: "$(globe) 전체",
          description: currentFilter === "all" ? "(현재)" : "",
          value: "all",
        },
        {
          label: "$(search) 특정 담당자 선택...",
          description: "",
          value: "select",
        },
      ];

      // 현재 선택된 특정 담당자가 있으면 표시
      if (typeof currentFilter === "object") {
        items.unshift({
          label: `$(person) ${currentFilter.displayName}`,
          description: "(현재 선택됨)",
          value: currentFilter,
        });
      }

      const selected = await vscode.window.showQuickPick(items, {
        placeHolder: `담당자 필터 선택 (현재: ${currentLabel})`,
      });

      if (!selected) {
        return;
      }

      if (selected.value === "select") {
        // 특정 담당자 선택
        const assignees = issueTreeProvider.getAvailableAssignees();

        if (assignees.length === 0) {
          // 이슈에서 담당자를 찾을 수 없으면 API로 검색
          const searchQuery = await vscode.window.showInputBox({
            prompt: "담당자 이름을 입력하세요",
            placeHolder: "홍길동",
          });

          if (!searchQuery) {
            return;
          }

          try {
            const users = await jiraClient.getProjectUsers(
              issueTreeProvider.getProjectFilter() || ""
            );
            const matchingUsers = users.filter(
              (u) =>
                u.displayName
                  .toLowerCase()
                  .includes(searchQuery.toLowerCase()) ||
                u.accountId.toLowerCase().includes(searchQuery.toLowerCase())
            );

            if (matchingUsers.length === 0) {
              vscode.window.showWarningMessage(
                `"${searchQuery}"와 일치하는 사용자를 찾을 수 없어요.`
              );
              return;
            }

            const userItems = matchingUsers.map((user) => ({
              label: user.displayName,
              description: user.accountId,
              user,
            }));

            const selectedUser = await vscode.window.showQuickPick(userItems, {
              placeHolder: "담당자를 선택하세요",
            });

            if (selectedUser) {
              issueTreeProvider.setAssigneeFilter({
                accountId: selectedUser.user.accountId,
                displayName: selectedUser.user.displayName,
              });
              await issueTreeProvider.refresh();
              vscode.window.showInformationMessage(
                `담당자 "${selectedUser.user.displayName}"로 필터링되었어요.`
              );
            }
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "Unknown error";
            vscode.window.showErrorMessage(
              `사용자 검색에 실패했어요: ${message}`
            );
          }
        } else {
          // 기존 이슈에서 담당자 목록 표시
          const userItems = assignees.map((user) => ({
            label: user.displayName,
            description: user.accountId,
            user,
          }));

          const selectedUser = await vscode.window.showQuickPick(userItems, {
            placeHolder: "담당자를 선택하세요",
          });

          if (selectedUser) {
            issueTreeProvider.setAssigneeFilter({
              accountId: selectedUser.user.accountId,
              displayName: selectedUser.user.displayName,
            });
            await issueTreeProvider.refresh();
            vscode.window.showInformationMessage(
              `담당자 "${selectedUser.user.displayName}"로 필터링되었어요.`
            );
          }
        }
      } else if (typeof selected.value === "object") {
        // 이미 선택된 특정 담당자 재선택
        issueTreeProvider.setAssigneeFilter(selected.value);
        await issueTreeProvider.refresh();
      } else {
        // 기본 필터 옵션 선택
        issueTreeProvider.setAssigneeFilter(selected.value);
        await issueTreeProvider.refresh();

        const labels: Record<string, string> = {
          mine: "내 이슈",
          unassigned: "담당자 없음",
          "mine+unassigned": "내 이슈 + 담당자 없음",
          all: "전체",
        };
        vscode.window.showInformationMessage(
          `"${labels[selected.value]}"로 필터링되었어요.`
        );
      }
    })
  );
}
