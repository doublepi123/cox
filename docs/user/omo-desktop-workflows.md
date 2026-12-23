# OmO Native in Cox

These controls apply to OmO Native conversations in Cox. They do not change how other providers run.

## View or control one subagent

Open **Thread details → Subagents**, then expand an OmO subagent. The console loads available records on demand and shows elapsed time and any token totals the engine reports. A partial record is marked, and missing usage does not mean zero usage.

Use **Send to subagent** to give just this subagent a correction, or **Stop only this subagent** to cancel it without stopping the main conversation or siblings. Cox checks that the child is active before sending. If it finishes at the moment the engine receives the send, OmO may continue its native session. Cox does not treat that as a confirmed steer and does not resend automatically. If an action is not confirmed, refresh details before trying again. Historical, unavailable, and unsupported sessions remain read-only.

## Choose Ultrawork or a parallel workflow

Choose **Ultrawork** (`ulw`) or **Start a parallel workflow** (`mass ulw`) to let OmO plan dependencies and run independent tasks in parallel. Cox remembers your selection for this conversation until you switch modes or click the selected button again to turn it off. Cox adds the keyword only when sending to OmO, leaving your draft unchanged. Neither mode applies to slash commands.

Open the OmO task graph in thread details to follow status, attempts, and dependencies. When the engine has assigned a subagent to a node, use **Open workflow subagent** to inspect that attempt. After a retry the link follows the newly assigned task.

## Choose a model profile

Under **Settings → Providers → OmO Native**, choose a main agent model profile. **Manual** retains the existing behavior; **Daily / Obsessive × Normal / Heavy** choose from an ordered set of models when starting a new session without an explicit model selection.

A profile only selects a model available to that OmO instance and allowed by its Cox model-service binding. If no candidate matches, choose a model explicitly or use Manual; Cox does not pick from a different account. Explicitly selected models and resumed conversations take precedence, and configured subagent/category roles are not overwritten.
