import React from "react";
import { useTranslation } from "react-i18next";
import { AgentStatusPage } from "../components/AgentStatusPage.js";

export default function AgentPage() {
  const { t } = useTranslation();

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-700 dark:bg-gray-800">
      <div className="border-b border-gray-200 pb-4 dark:border-gray-700">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          {t("agent.title")}
        </h2>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">{t("agent.description")}</p>
      </div>
      <AgentStatusPage />
    </div>
  );
}
