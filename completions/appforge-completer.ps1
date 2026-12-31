Register-ArgumentCompleter -Native -CommandName @('appforge', 'appforge.cmd') -ScriptBlock {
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
    $prev = if ($wordToComplete -and $tokens.Count -ge 2) { $tokens[$tokens.Count - 2] } elseif ($tokens.Count -ge 1) { $tokens[$tokens.Count - 1] } else { '' }
    if ($prev -eq '--home' -or $prev -eq '--project') { return }

    $opts = switch ($cmd) {
        'version' { @('--json', '-h', '--help') }
        'status' { @('--json', '-h', '--help') }
        'doctor' { @('--fix', '--json', '--home', '-h', '--help') }
        'update' { @('--dry-run', '--force', '--quiet-notes', '-h', '--help') }
        'uninstall' { @('-y', '--yes', '--keep-data', '--purge-data', '--keep-browser', '--home', '-h', '--help') }
        'completion' { @('zsh', 'bash', 'pwsh', '-h', '--help') }
        'register' { @('all', 'vscode', 'claude', '-h', '--help') }
        'unregister' { @('all', 'vscode', 'claude', '-h', '--help') }
        'setup' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub -and $wordToComplete -notlike '-*') { @('all', 'browser', 'models') }
            elseif ($sub -ne 'browser' -and (($tokens.Count -eq 3 -and -not $wordToComplete) -or ($tokens.Count -eq 4 -and $wordToComplete -eq $tokens[3] -and $wordToComplete -notlike '-*'))) { @('small', 'balanced', 'best') }
            else { @('-h', '--help') }
        }
        'config' { if ($tokens.Count -le 3 -and $wordToComplete -eq $sub -and $wordToComplete -notlike '-*') { @('list', 'get', 'set', 'reset', 'path') } else { @('--json', '-h', '--help') } }
        'memory' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub -and $wordToComplete -notlike '-*') {
                @('stats', 'list', 'recall', 'read', 'write', 'forget', 'consolidate', 'reindex', 'reset', 'path')
            } else {
                @('--scope', '--project', '--limit', '--budget', '--kind', '--title', '--body', '--tags', '--pinned', '--empty', '--json', '-h', '--help')
            }
        }
        'skills' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub -and $wordToComplete -notlike '-*') {
                @('sync', 'list', 'search', 'get', 'show', 'install', 'lint', 'sources')
            } elseif ($sub -eq 'sources' -and (($tokens.Count -eq 3 -and -not $wordToComplete) -or ($tokens.Count -eq 4 -and $wordToComplete -eq $tokens[3] -and $wordToComplete -notlike '-*'))) {
                @('list', 'add', 'enable', 'disable', 'remove')
            } else {
                @('--force', '--kind', '--source', '--limit', '--client', '--scope', '--project', '--overwrite', '--accept-risks', '--json', '-h', '--help')
            }
        }
        'repos' {
            if ($tokens.Count -le 3 -and $wordToComplete -eq $sub -and $wordToComplete -notlike '-*') {
                @('search', 'details', 'compare', 'tree', 'read')
            } else {
                @('--language', '--license', '--min-stars', '--pushed-within', '--wait', '--path', '--depth', '--ref', '--json', '-h', '--help')
            }
        }
        'help' { $top }
        default { @() }
    }
    $opts | Where-Object { $_ -like "$wordToComplete*" } |
        ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterName', $_) }
}
