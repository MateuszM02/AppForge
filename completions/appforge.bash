_appforge_completions() {
  local cur="${COMP_WORDS[COMP_CWORD]:-}"
  local prev="${COMP_WORDS[COMP_CWORD-1]:-}"
  local top="serve version status doctor update update-check uninstall completion register unregister setup config memory skills repos help -h --help -v --version"

  if [[ "$COMP_CWORD" -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "$top" -- "$cur") )
    return
  fi

  case "$prev" in
    --home|--project)
      COMPREPLY=( $(compgen -d -- "$cur") )
      return
      ;;
  esac

  case "${COMP_WORDS[1]:-}" in
    version|status) COMPREPLY=( $(compgen -W "--json" -- "$cur") ) ;;
    doctor) COMPREPLY=( $(compgen -W "--fix --json --home" -- "$cur") ) ;;
    update) COMPREPLY=( $(compgen -W "--dry-run --force --quiet-notes" -- "$cur") ) ;;
    uninstall) COMPREPLY=( $(compgen -W "-y --yes --keep-data --purge-data --keep-browser --home" -- "$cur") ) ;;
    completion) COMPREPLY=( $(compgen -W "zsh bash pwsh" -- "$cur") ) ;;
    register|unregister) COMPREPLY=( $(compgen -W "all vscode claude" -- "$cur") ) ;;
    setup)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "all browser models -h --help" -- "$cur") )
      elif [[ "$COMP_CWORD" -eq 3 && "${COMP_WORDS[2]:-}" != "browser" ]]; then
        COMPREPLY=( $(compgen -W "small balanced best -h --help" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "-h --help" -- "$cur") )
      fi
      ;;
    config)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "list get set reset path" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--json" -- "$cur") )
      fi
      ;;
    memory)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "stats list recall read write forget consolidate reindex reset path" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--scope --project --limit --budget --kind --title --body --tags --pinned --empty --json" -- "$cur") )
      fi
      ;;
    skills)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "sync list search get show install lint sources" -- "$cur") )
      elif [[ "$COMP_CWORD" -eq 3 && "${COMP_WORDS[2]:-}" == "sources" ]]; then
        COMPREPLY=( $(compgen -W "list add enable disable remove -h --help" -- "$cur") )
      elif [[ "${COMP_WORDS[2]:-}" == "sources" ]]; then
        COMPREPLY=( $(compgen -W "--json -h --help" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--force --kind --source --limit --client --scope --project --overwrite --accept-risks --json -h --help" -- "$cur") )
      fi
      ;;
    repos)
      if [[ "$COMP_CWORD" -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "search details compare tree read" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--language --license --min-stars --pushed-within --wait --path --depth --ref --json" -- "$cur") )
      fi
      ;;
    help)
      COMPREPLY=( $(compgen -W "$top" -- "$cur") )
      ;;
  esac
}
complete -F _appforge_completions appforge
