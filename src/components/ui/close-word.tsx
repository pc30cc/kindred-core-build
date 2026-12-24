import { useTranslation } from "@/i18n";

/** The name of a dialog's or a sheet's close button, in the panel's language. */
export function CloseWord() {
  const { t } = useTranslation();
  const word = t("common.close");
  return <>{word && word !== "common.close" ? word : "Close"}</>;
}
