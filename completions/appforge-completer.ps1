Register-ArgumentCompleter -Native -CommandName appforge -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)
    $tokens = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })
    $top = @('serve', 'version', 'status', 'doctor', 'update', 'update-check', 'uninstall', 'completion', 'register', 'unregister', 'setup', 'config', 'memory', 'skills', 'repos', 'help', '-h', '--help', '-v', '--version')

    if ($tokens.Count -le 2 -and ($tokens.Count -eq 1 -or $wordToComplete -eq $tokens[1])) {
        $top | Where-Object { $_ -like "$wordToComplete*" } |
            ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
        return
    }

    $cmd = $tokens[1]
    $sub = if ($tokens.Count -ge 3) { $tokens[2] } else { '' }
    $opts = switch ($cmd) {
        'version' { @('--json') }
        'status' { @('--json') }
        'doctor' { @('--fix', '--json', '--home') }
        'update' { @('--dry-run', '--force', '--quiet-notes') }
        'uninstall' { @('-y', '--yes', '--keep-data', '--purge-data', '--keep-browser', '--home') }
        'completion' { @('zsh', 'bash', 'pwsh') }
        'register' { @('all', 'vscode', 'claude') }
        'unregister' { @('all', 'vscode', 'claude') }
        'setup' { if ($tokens.Count -le 3 -and $wordToComplete -eq $sub) { @('all', 'browser', 'models') } else { @('small', 'balanced', 'best') } }
        'config' { if ($tokens.Count -le 3 -and $wordToComplete -eq $sub) { @('list', 'get', 'set', 'reset', 'path') } else { @('--json') } }
        'memory' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub) {
                @('stats', 'list', 'recall', 'read', 'write', 'forget', 'consolidate', 'reindex', 'reset', 'path')
            } else {
                @('--scope', '--project', '--limit', '--budget', '--kind', '--title', '--body', '--tags', '--pinned', '--empty', '--json')
            }
        }
        'skills' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub) {
                @('sync', 'list', 'search', 'get', 'show', 'install', 'lint', 'sources')
            } else {
                @('--force', '--kind', '--source', '--limit', '--client', '--scope', '--project', '--overwrite', '--accept-risks', '--json')
            }
        }
        'repos' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub) {
                @('search', 'details', 'compare', 'tree', 'read')
            } else {
                @('--language', '--license', '--min-stars', '--pushed-within', '--wait', '--path', '--depth', '--ref', '--json')
            }
        }
        'help' { $top }
        default { @() }
    }
    $opts | Where-Object { $_ -like "$wordToComplete*" } |
        ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterName', $_) }
}
