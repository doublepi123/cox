import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { useProject } from "~/state/entities";

export function HandoffScope({
  environmentId,
  projectId,
  consult,
  attachments = [],
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  consult: boolean;
  attachments?: readonly { name: string }[];
}) {
  const project = useProject(scopeProjectRef(environmentId, projectId));
  const { t, language } = useTranslation();
  const zh = language === "zh";
  return (
    <div className="grid min-w-0 gap-1 text-xs text-muted-foreground wrap-anywhere">
      <p title={project?.workspaceRoot}>
        {t("Project")} · {project?.title ?? projectId}
      </p>
      <p>
        {attachments.length
          ? `${t("Attachments")}: ${attachments.map((item) => item.name).join(" · ")}`
          : zh
            ? "不发送附件"
            : "No attachments"}
        {" · "}
        {consult
          ? zh
            ? "只读咨询，可能产生费用，不改文件、不建任务。"
            : "Read-only advice may incur costs. No edits or task creation."
          : zh
            ? "运行可能产生费用，可按权限修改文件；不额外授权合入、推送或发布。"
            : "Runs may incur costs and edit files within existing permissions. No additional merge, push or release authorization."}
      </p>
    </div>
  );
}

export function HandoffDetails({
  children,
  count,
}: {
  readonly children: ReactNode;
  readonly count: number;
}) {
  const zh = useTranslation().language === "zh";
  if (!count) return null;
  return (
    <details className="min-w-0 text-sm">
      <summary className="min-h-11 cursor-pointer content-center text-foreground sm:min-h-8">
        {zh ? `核对 ${count} 个岗位的模型与权限` : `Review models and permissions (${count})`}
      </summary>
      <div className="grid gap-2 py-2 text-sm wrap-anywhere text-muted-foreground">{children}</div>
    </details>
  );
}

export function HandoffRepair({
  environmentId,
  workflowsOff,
}: {
  environmentId: EnvironmentId;
  workflowsOff: boolean;
}) {
  const zh = useTranslation().language === "zh";
  return (
    <Link
      className="ms-2 inline-flex min-h-11 items-center text-primary underline underline-offset-2 sm:min-h-7"
      to={workflowsOff ? "/settings/scheduled-tasks" : "/settings/providers"}
      hash={workflowsOff ? "workflows-beta" : ""}
      search={{ environmentId }}
    >
      {workflowsOff
        ? zh
          ? "打开工作流设置"
          : "Open workflow settings"
        : zh
          ? "连接模型"
          : "Open provider settings"}
    </Link>
  );
}

export function StoreReference({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const zh = useTranslation().language === "zh";
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {zh
        ? "将引用写入任务正文（取消勾选仅供本次运行参考）"
        : "Save reference in task description (unchecked: this run only)"}
    </label>
  );
}
