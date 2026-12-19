#!/usr/bin/env bash

# Replace the paired 8787/Tunnel LaunchAgents as one recoverable operation.
# Call only after source, Root Gate, and Tunnel preflights have passed.
launchctl_service_matches_plist() {
  local domain="$1"
  local plist="$2"
  local expected_label expected_program info argument
  expected_label="$(/usr/bin/python3 -c 'import plistlib,sys; print(plistlib.load(open(sys.argv[1],"rb"))["Label"])' "$plist")" || return 1
  expected_program="$(/usr/bin/python3 -c 'import plistlib,sys; print(plistlib.load(open(sys.argv[1],"rb"))["Program"])' "$plist")" || return 1
  info="$(launchctl print "$domain/$expected_label" 2>/dev/null)" || return 1
  [[ "$info" == *"$expected_label"* && "$info" == *"$expected_program"* ]] || return 1
  while IFS= read -r argument; do
    [[ -n "$argument" ]] || continue
    [[ "$info" == *"$argument"* ]] || return 1
  done < <(/usr/bin/python3 -c 'import plistlib,sys; print("\n".join(plistlib.load(open(sys.argv[1],"rb"))["ProgramArguments"]))' "$plist")
  return 0
}

launchctl_bootstrap_verified() {
  local domain="$1"
  local plist="$2"
  local attempt output
  LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL=""
  for attempt in 1 2 3 4 5; do
    if output="$(launchctl bootstrap "$domain" "$plist" 2>&1)"; then
      LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL=""
    else
      LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL="${output:-launchctl bootstrap returned failure}"
    fi
    if launchctl_service_matches_plist "$domain" "$plist"; then return 0; fi
    sleep "$attempt"
  done
  return 1
}

launch_agent_pair_install_transaction() {
  LAUNCH_AGENT_ROLLBACK_RESULT="NOT_NEEDED"
  local domain="$1"
  local server_label="$2"
  local tunnel_label="$3"
  local previous_server_job_label="$4"
  local next_server_job_label="$5"
  local server_plist="$6"
  local tunnel_plist="$7"
  local server_candidate="$8"
  local tunnel_candidate="$9"
  local transaction_dir="${10}"
  local server_service="$domain/$server_label"
  local tunnel_service="$domain/$tunnel_label"
  local had_server_agent=0
  local had_tunnel_agent=0
  local had_server_plist=0
  local had_tunnel_plist=0
  local failure=""
  local bootstrap_output=""
  local rollback_failure=0
  local new_server_bootstrap_attempted=0
  local new_tunnel_bootstrap_attempted=0

  [[ -f "$server_candidate" && -f "$tunnel_candidate" ]] || {
    echo "LaunchAgent candidates are missing; existing services were not changed." >&2
    return 1
  }
  mkdir -p "$transaction_dir" || return 1

  if [[ -e "$server_plist" ]]; then
    cp -p "$server_plist" "$transaction_dir/server.plist" || return 1
    had_server_plist=1
  fi
  if [[ -e "$tunnel_plist" ]]; then
    cp -p "$tunnel_plist" "$transaction_dir/tunnel.plist" || return 1
    had_tunnel_plist=1
  fi
  if launchctl print "$server_service" >/dev/null 2>&1; then had_server_agent=1; fi
  if launchctl print "$tunnel_service" >/dev/null 2>&1; then had_tunnel_agent=1; fi

  if [[ "$had_server_agent" == "1" ]] && ! launchctl bootout "$server_service" >/dev/null 2>&1; then
    failure="could not stop the existing Supervisor LaunchAgent"
  fi
  if [[ -z "$failure" && "$had_tunnel_agent" == "1" ]] && ! launchctl bootout "$tunnel_service" >/dev/null 2>&1; then
    failure="could not stop the existing Tunnel LaunchAgent"
  fi
  if [[ -z "$failure" ]]; then
    launchctl remove "$previous_server_job_label" >/dev/null 2>&1 || true
    launchctl remove "$next_server_job_label" >/dev/null 2>&1 || true
    mv -f "$server_candidate" "$server_plist" || failure="could not publish the new Supervisor plist"
  fi
  if [[ -z "$failure" ]]; then
    mv -f "$tunnel_candidate" "$tunnel_plist" || failure="could not publish the new Tunnel plist"
  fi
  if [[ -z "$failure" ]]; then
    new_server_bootstrap_attempted=1
    if ! launchctl_bootstrap_verified "$domain" "$server_plist"; then failure="could not load the new Supervisor LaunchAgent"; bootstrap_output="$LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL"; fi
    [[ -z "$bootstrap_output" ]] || echo "LAUNCH_AGENT_BOOTSTRAP_ERROR service=supervisor detail=${bootstrap_output//$'\n'/ }" >&2
  fi
  if [[ -z "$failure" ]]; then
    new_tunnel_bootstrap_attempted=1
    if ! launchctl_bootstrap_verified "$domain" "$tunnel_plist"; then failure="could not load the new Tunnel LaunchAgent"; bootstrap_output="$LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL"; fi
    [[ -z "$bootstrap_output" ]] || echo "LAUNCH_AGENT_BOOTSTRAP_ERROR service=tunnel detail=${bootstrap_output//$'\n'/ }" >&2
  fi

  if [[ -z "$failure" ]]; then
    if ! {
      printf 'had_server_agent=%s\n' "$had_server_agent"
      printf 'had_tunnel_agent=%s\n' "$had_tunnel_agent"
      printf 'had_server_plist=%s\n' "$had_server_plist"
      printf 'had_tunnel_plist=%s\n' "$had_tunnel_plist"
      printf 'previous_server_job_label=%s\n' "$previous_server_job_label"
      printf 'next_server_job_label=%s\n' "$next_server_job_label"
    } > "$transaction_dir/transaction-state"; then
      failure="could not persist postflight rollback state"
    else
      chmod 600 "$transaction_dir/transaction-state" || failure="could not protect postflight rollback state"
    fi
  fi

  if [[ -z "$failure" ]]; then
    echo "LAUNCH_AGENT_TRANSACTION=PASS previous_supervisor_loaded=$had_server_agent previous_tunnel_loaded=$had_tunnel_agent"
    return 0
  fi

  echo "LAUNCH_AGENT_TRANSACTION=ROLLBACK reason=${failure// /_}" >&2
  if [[ "$new_tunnel_bootstrap_attempted" == "1" ]] && launchctl print "$tunnel_service" >/dev/null 2>&1 && ! launchctl bootout "$tunnel_service" >/dev/null 2>&1; then
    rollback_failure=1
  fi
  if [[ "$new_server_bootstrap_attempted" == "1" ]] && launchctl print "$server_service" >/dev/null 2>&1 && ! launchctl bootout "$server_service" >/dev/null 2>&1; then
    rollback_failure=1
  fi
  launchctl remove "$next_server_job_label" >/dev/null 2>&1 || true

  if [[ "$had_server_plist" == "1" ]]; then
    local restore_server="${server_plist}.restore.$$"
    if cp -p "$transaction_dir/server.plist" "$restore_server" && mv -f "$restore_server" "$server_plist"; then :; else rollback_failure=1; rm -f "$restore_server"; fi
  else
    rm -f "$server_plist" || rollback_failure=1
  fi
  if [[ "$had_tunnel_plist" == "1" ]]; then
    local restore_tunnel="${tunnel_plist}.restore.$$"
    if cp -p "$transaction_dir/tunnel.plist" "$restore_tunnel" && mv -f "$restore_tunnel" "$tunnel_plist"; then :; else rollback_failure=1; rm -f "$restore_tunnel"; fi
  else
    rm -f "$tunnel_plist" || rollback_failure=1
  fi

  if [[ "$rollback_failure" == "0" && "$had_server_agent" == "1" ]] && ! launchctl_service_matches_plist "$domain" "$server_plist" && ! launchctl_bootstrap_verified "$domain" "$server_plist"; then rollback_failure=1; fi
  if [[ "$rollback_failure" == "0" && "$had_tunnel_agent" == "1" ]] && ! launchctl_service_matches_plist "$domain" "$tunnel_plist" && ! launchctl_bootstrap_verified "$domain" "$tunnel_plist"; then rollback_failure=1; fi

  if [[ "$rollback_failure" == "0" ]]; then
    LAUNCH_AGENT_ROLLBACK_RESULT="PASS"
    echo "LAUNCH_AGENT_ROLLBACK=PASS" >&2
  else
    LAUNCH_AGENT_ROLLBACK_RESULT="FAIL"
    echo "LAUNCH_AGENT_ROLLBACK=FAIL; preserve transaction backup at $transaction_dir and keep formal Tunnel disabled." >&2
  fi
  return 1
}

launch_agent_pair_rollback_transaction() {
  LAUNCH_AGENT_ROLLBACK_RESULT="FAIL"
  local domain="$1"
  local server_label="$2"
  local tunnel_label="$3"
  local server_plist="$4"
  local tunnel_plist="$5"
  local transaction_dir="$6"
  local state_file="$transaction_dir/transaction-state"
  [[ -f "$state_file" && ! -L "$state_file" ]] || {
    echo "LaunchAgent rollback state is missing; preserve $transaction_dir." >&2
    return 1
  }
  local had_server_agent had_tunnel_agent had_server_plist had_tunnel_plist previous_server_job_label next_server_job_label
  had_server_agent="$(awk -F= '$1=="had_server_agent"{print $2}' "$state_file")"
  had_tunnel_agent="$(awk -F= '$1=="had_tunnel_agent"{print $2}' "$state_file")"
  had_server_plist="$(awk -F= '$1=="had_server_plist"{print $2}' "$state_file")"
  had_tunnel_plist="$(awk -F= '$1=="had_tunnel_plist"{print $2}' "$state_file")"
  previous_server_job_label="$(awk -F= '$1=="previous_server_job_label"{print $2}' "$state_file")"
  next_server_job_label="$(awk -F= '$1=="next_server_job_label"{print $2}' "$state_file")"
  for value in "$had_server_agent" "$had_tunnel_agent" "$had_server_plist" "$had_tunnel_plist"; do
    [[ "$value" == "0" || "$value" == "1" ]] || { echo "LaunchAgent rollback state is invalid; preserve $transaction_dir." >&2; return 1; }
  done

  local server_service="$domain/$server_label"
  local tunnel_service="$domain/$tunnel_label"
  if launchctl print "$tunnel_service" >/dev/null 2>&1 && ! launchctl bootout "$tunnel_service" >/dev/null 2>&1; then
    echo "Unable to stop the new Tunnel agent; do not load an old connector. Preserve $transaction_dir." >&2
    return 1
  fi
  if launchctl print "$server_service" >/dev/null 2>&1 && ! launchctl bootout "$server_service" >/dev/null 2>&1; then
    echo "Unable to stop the new Supervisor agent; preserve $transaction_dir." >&2
    return 1
  fi
  [[ -z "$next_server_job_label" ]] || launchctl remove "$next_server_job_label" >/dev/null 2>&1 || true

  local rollback_failure=0
  if [[ "$had_server_plist" == "1" ]]; then
    local restore_server="${server_plist}.restore.$$"
    if cp -p "$transaction_dir/server.plist" "$restore_server" && mv -f "$restore_server" "$server_plist"; then :; else rollback_failure=1; rm -f "$restore_server"; fi
  else
    rm -f "$server_plist" || rollback_failure=1
  fi
  if [[ "$had_tunnel_plist" == "1" ]]; then
    local restore_tunnel="${tunnel_plist}.restore.$$"
    if cp -p "$transaction_dir/tunnel.plist" "$restore_tunnel" && mv -f "$restore_tunnel" "$tunnel_plist"; then :; else rollback_failure=1; rm -f "$restore_tunnel"; fi
  else
    rm -f "$tunnel_plist" || rollback_failure=1
  fi
  if [[ "$rollback_failure" == "0" && "$had_server_agent" == "1" ]] && ! launchctl_bootstrap_verified "$domain" "$server_plist"; then rollback_failure=1; fi
  if [[ "$rollback_failure" == "0" && "$had_tunnel_agent" == "1" ]] && ! launchctl_bootstrap_verified "$domain" "$tunnel_plist"; then rollback_failure=1; fi

  if [[ "$rollback_failure" == "0" ]]; then
    LAUNCH_AGENT_ROLLBACK_RESULT="PASS"
    echo "LAUNCH_AGENT_ROLLBACK=PASS"
    return 0
  fi
  echo "LAUNCH_AGENT_ROLLBACK=FAIL; preserve $transaction_dir and keep the formal Tunnel disabled." >&2
  return 1
}

# Replace only the 8787 Supervisor LaunchAgent. This path is used when an
# authorized local update must leave the existing Tunnel plist and process
# untouched. Keep the paired transaction above for the default paired install.
launch_agent_server_install_transaction() {
  LAUNCH_AGENT_ROLLBACK_RESULT="NOT_NEEDED"
  local domain="$1"
  local server_label="$2"
  local previous_server_job_label="$3"
  local next_server_job_label="$4"
  local server_plist="$5"
  local server_candidate="$6"
  local transaction_dir="$7"
  local service="$domain/$server_label"
  local had_server_agent=0
  local had_server_plist=0
  local new_server_bootstrap_attempted=0
  local failure=""
  local bootstrap_output=""
  local rollback_failure=0

  [[ "$server_label" =~ ^[A-Za-z0-9._-]+$ && "$previous_server_job_label" =~ ^[A-Za-z0-9._-]+$ && "$next_server_job_label" =~ ^[A-Za-z0-9._-]+$ ]] || {
    echo "Invalid Supervisor LaunchAgent identity; no services were changed." >&2
    return 1
  }
  [[ -f "$server_candidate" && ! -L "$server_candidate" ]] || {
    echo "Supervisor LaunchAgent candidate is missing or unsafe; no services were changed." >&2
    return 1
  }
  mkdir -p "$transaction_dir" || return 1

  if [[ -e "$server_plist" || -L "$server_plist" ]]; then
    [[ -f "$server_plist" && ! -L "$server_plist" ]] || {
      echo "Existing Supervisor plist is not a regular file; no services were changed." >&2
      return 1
    }
    cp -p "$server_plist" "$transaction_dir/server.plist" || return 1
    had_server_plist=1
  fi
  if launchctl print "$service" >/dev/null 2>&1; then had_server_agent=1; fi
  if [[ "$had_server_agent" == "1" && "$had_server_plist" != "1" ]]; then
    echo "Loaded Supervisor has no plist rollback source; no services were changed." >&2
    return 1
  fi
  if [[ "$had_server_agent" == "1" ]] && ! launchctl_service_matches_plist "$domain" "$server_plist"; then
    echo "Loaded Supervisor does not match its plist; no services were changed." >&2
    return 1
  fi

  if [[ "$had_server_agent" == "1" ]] && ! launchctl bootout "$service" >/dev/null 2>&1; then
    failure="could not stop the existing Supervisor LaunchAgent"
  fi
  if [[ -z "$failure" ]]; then
    launchctl remove "$previous_server_job_label" >/dev/null 2>&1 || true
    launchctl remove "$next_server_job_label" >/dev/null 2>&1 || true
    mv -f "$server_candidate" "$server_plist" || failure="could not publish the new Supervisor plist"
  fi
  if [[ -z "$failure" ]]; then
    new_server_bootstrap_attempted=1
    if ! launchctl_bootstrap_verified "$domain" "$server_plist"; then
      failure="could not load the new Supervisor LaunchAgent"
      bootstrap_output="$LAUNCH_AGENT_BOOTSTRAP_ERROR_DETAIL"
    fi
    [[ -z "$bootstrap_output" ]] || echo "LAUNCH_AGENT_BOOTSTRAP_ERROR service=supervisor detail=${bootstrap_output//$'\n'/ }" >&2
  fi
  if [[ -z "$failure" ]]; then
    if ! {
      printf 'had_server_agent=%s\n' "$had_server_agent"
      printf 'had_server_plist=%s\n' "$had_server_plist"
      printf 'previous_server_job_label=%s\n' "$previous_server_job_label"
      printf 'next_server_job_label=%s\n' "$next_server_job_label"
    } > "$transaction_dir/transaction-state"; then
      failure="could not persist Supervisor rollback state"
    else
      chmod 600 "$transaction_dir/transaction-state" || failure="could not protect Supervisor rollback state"
    fi
  fi

  if [[ -z "$failure" ]]; then
    echo "LAUNCH_AGENT_SERVER_TRANSACTION=PASS previous_supervisor_loaded=$had_server_agent"
    return 0
  fi

  echo "LAUNCH_AGENT_SERVER_TRANSACTION=ROLLBACK reason=${failure// /_}" >&2
  if [[ "$new_server_bootstrap_attempted" == "1" ]] && launchctl print "$service" >/dev/null 2>&1; then
    if ! launchctl_service_matches_plist "$domain" "$server_plist" || ! launchctl bootout "$service" >/dev/null 2>&1; then
      rollback_failure=1
    fi
  fi
  launchctl remove "$next_server_job_label" >/dev/null 2>&1 || true
  if [[ "$had_server_plist" == "1" ]]; then
    local restore_server="${server_plist}.restore.$$"
    if cp -p "$transaction_dir/server.plist" "$restore_server" && mv -f "$restore_server" "$server_plist"; then :; else rollback_failure=1; rm -f "$restore_server"; fi
  else
    rm -f "$server_plist" || rollback_failure=1
  fi
  if [[ "$rollback_failure" == "0" && "$had_server_agent" == "1" ]] && ! launchctl_bootstrap_verified "$domain" "$server_plist"; then
    rollback_failure=1
  fi

  if [[ "$rollback_failure" == "0" ]]; then
    LAUNCH_AGENT_ROLLBACK_RESULT="PASS"
    echo "LAUNCH_AGENT_SERVER_ROLLBACK=PASS" >&2
  else
    LAUNCH_AGENT_ROLLBACK_RESULT="FAIL"
    echo "LAUNCH_AGENT_SERVER_ROLLBACK=FAIL; preserve transaction backup at $transaction_dir." >&2
  fi
  return 1
}

launch_agent_server_rollback_transaction() {
  LAUNCH_AGENT_ROLLBACK_RESULT="FAIL"
  local domain="$1"
  local server_label="$2"
  local server_plist="$3"
  local transaction_dir="$4"
  local state_file="$transaction_dir/transaction-state"
  [[ -f "$state_file" && ! -L "$state_file" ]] || {
    echo "Supervisor rollback state is missing; preserve $transaction_dir." >&2
    return 1
  }
  local had_server_agent had_server_plist previous_server_job_label next_server_job_label value
  had_server_agent="$(awk -F= '$1=="had_server_agent"{print $2}' "$state_file")"
  had_server_plist="$(awk -F= '$1=="had_server_plist"{print $2}' "$state_file")"
  previous_server_job_label="$(awk -F= '$1=="previous_server_job_label"{print $2}' "$state_file")"
  next_server_job_label="$(awk -F= '$1=="next_server_job_label"{print $2}' "$state_file")"
  for value in "$had_server_agent" "$had_server_plist"; do
    [[ "$value" == "0" || "$value" == "1" ]] || { echo "Supervisor rollback state is invalid; preserve $transaction_dir." >&2; return 1; }
  done
  [[ "$previous_server_job_label" =~ ^[A-Za-z0-9._-]+$ && "$next_server_job_label" =~ ^[A-Za-z0-9._-]+$ ]] || {
    echo "Supervisor rollback labels are invalid; preserve $transaction_dir." >&2
    return 1
  }
  [[ "$had_server_agent" != "1" || "$had_server_plist" == "1" ]] || {
    echo "Loaded Supervisor rollback source is missing; preserve $transaction_dir." >&2
    return 1
  }

  local service="$domain/$server_label"
  if launchctl print "$service" >/dev/null 2>&1; then
    if ! launchctl_service_matches_plist "$domain" "$server_plist" || ! launchctl bootout "$service" >/dev/null 2>&1; then
      echo "Unable to stop the candidate Supervisor; preserve $transaction_dir." >&2
      return 1
    fi
  fi
  launchctl remove "$next_server_job_label" >/dev/null 2>&1 || true

  local rollback_failure=0
  if [[ "$had_server_plist" == "1" ]]; then
    local restore_server="${server_plist}.restore.$$"
    if cp -p "$transaction_dir/server.plist" "$restore_server" && mv -f "$restore_server" "$server_plist"; then :; else rollback_failure=1; rm -f "$restore_server"; fi
  else
    rm -f "$server_plist" || rollback_failure=1
  fi
  if [[ "$rollback_failure" == "0" && "$had_server_agent" == "1" ]] && ! launchctl_bootstrap_verified "$domain" "$server_plist"; then
    rollback_failure=1
  fi

  if [[ "$rollback_failure" == "0" ]]; then
    LAUNCH_AGENT_ROLLBACK_RESULT="PASS"
    echo "LAUNCH_AGENT_SERVER_ROLLBACK=PASS"
    return 0
  fi
  echo "LAUNCH_AGENT_SERVER_ROLLBACK=FAIL; preserve $transaction_dir." >&2
  return 1
}
