const vscode = require('vscode');
const { spawn } = require('node:child_process');

const INTELLIGENCE = ['org.ersa.Intelligence1', '/org/ersa/Intelligence', 'org.ersa.Intelligence1'];

// VS Code has no D-Bus of its own, so busctl carries the call.
function busctl(args) {
  return spawn('busctl', ['--user', '--json=short', '--timeout=720', 'call', ...INTELLIGENCE, ...args]);
}

function summarize(text, token) {
  return new Promise((resolve, reject) => {
    const child = busctl(['Transform', 'ss', '--', 'summarize', text]);
    let output = '';
    let error = '';
    const cancel = token.onCancellationRequested(() => {
      child.kill();
      busctl(['Cancel']).on('error', () => {});
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error = (error + chunk).slice(-512); });
    child.on('error', reject);
    child.on('close', code => {
      cancel.dispose();
      if (token.isCancellationRequested) return resolve(null);
      if (code !== 0) return reject(new Error(error.trim().replace(/^Call failed: /, '') || 'Ersa returned no summary.'));
      resolve(JSON.parse(output).data[0]);
    });
  });
}

async function replaceSelection() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selections.length !== 1 || editor.selection.isEmpty) return;
  const { document, selection } = editor;
  const version = document.version;
  const text = document.getText(selection);
  if (Buffer.byteLength(text, 'utf8') > 8192) {
    return vscode.window.showInformationMessage('Select a shorter passage (up to 8 KiB).');
  }
  try {
    await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'Summarizing with Ersa',
      cancellable: true
    }, async (_, token) => {
      const summary = await summarize(text, token);
      if (!summary || token.isCancellationRequested) return;
      if (vscode.window.activeTextEditor !== editor || document.isClosed ||
          document.version !== version || editor.selections.length !== 1 ||
          !editor.selection.isEqual(selection)) {
        return vscode.window.showInformationMessage('Selection changed. Summary discarded.');
      }
      const applied = await editor.edit(edit => edit.replace(selection, summary), {
        undoStopBefore: true, undoStopAfter: true
      });
      if (!applied) throw new Error('The editor could not apply the summary.');
    });
  } catch (error) {
    vscode.window.showErrorMessage('Ersa Intelligence: ' + error.message);
  }
}

exports.activate = context => {
  context.subscriptions.push(vscode.commands.registerCommand('ersa.summarize', replaceSelection));
};
