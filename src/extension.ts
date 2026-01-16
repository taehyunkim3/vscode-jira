import * as vscode from 'vscode';
import { JiraClient } from './jira/client';
import { JiraIssueTreeProvider, JiraIssueDragAndDropController } from './views/issueTreeProvider';
import { registerCommands } from './commands';

/**
 * 익스텐션 활성화 시 호출
 */
export function activate(context: vscode.ExtensionContext): void {
  console.log('Jira for Cursor 익스텐션이 활성화되었어요!');

  // Jira 클라이언트 초기화
  const jiraClient = new JiraClient();

  // 이슈 목록 TreeView Provider 초기화
  const issueTreeProvider = new JiraIssueTreeProvider(jiraClient);
  
  // 드래그 앤 드롭 컨트롤러 초기화
  const dragAndDropController = new JiraIssueDragAndDropController(
    jiraClient,
    issueTreeProvider
  );
  
  // TreeView 등록 (드래그 앤 드롭 지원)
  const treeView = vscode.window.createTreeView('jira.issueList', {
    treeDataProvider: issueTreeProvider,
    showCollapseAll: true,
    dragAndDropController: dragAndDropController,
    canSelectMany: false,
  });
  context.subscriptions.push(treeView);

  // 커맨드 등록
  registerCommands(context, jiraClient, issueTreeProvider);

  // 설정 변경 감지
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('jira')) {
        jiraClient.loadConfig();
        issueTreeProvider.refresh();
      }
    })
  );

  // 초기 로드 (설정이 있는 경우)
  if (jiraClient.isConfigured()) {
    issueTreeProvider.refresh();
  } else {
    // 설정이 없으면 안내 메시지
    vscode.window
      .showInformationMessage(
        'Jira for Cursor를 사용하려면 설정이 필요해요.',
        '지금 설정하기'
      )
      .then((selection) => {
        if (selection === '지금 설정하기') {
          vscode.commands.executeCommand('jira.configure');
        }
      });
  }
}

/**
 * 익스텐션 비활성화 시 호출
 */
export function deactivate(): void {
  console.log('Jira for Cursor 익스텐션이 비활성화되었어요.');
}
