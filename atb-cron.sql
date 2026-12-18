-- Run once (already applied on project yswbiogwhklhfrkeatpp). Copies the existing 'ctb-alerts-scan' job (same secret/headers/timeout), points it at atb-alerts, every 3 minutes.
select cron.schedule('atb-server-scan', '*/3 * * * *', replace(command, 'functions/v1/alerts', 'functions/v1/atb-alerts'))
from cron.job where jobname = 'ctb-alerts-scan' and not exists (select 1 from cron.job where jobname = 'atb-server-scan');
-- Pause:   select cron.unschedule('atb-server-scan');
-- Dry-run (no Telegram): call the function with body {"action":"scan","dry":true}
