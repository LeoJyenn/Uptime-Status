-- Replace only the action CHECK from 0011, preserving rows and indexes.
ALTER TABLE agent_commands
  DROP CONSTRAINT agent_commands_action_check,
  ADD CONSTRAINT agent_commands_action_check
    CHECK (action IN ('upgrade', 'restart', 're_report', 'check_update', 'uninstall'));
