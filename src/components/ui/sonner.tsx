import { useTheme } from "next-themes";
import { Toaster as Sonner, toast } from "sonner";
import { useI18n } from "@/i18n";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/** The panel's header (60px, Art's 64px) and a little air. */
const TOP_OFFSET = { top: "72px" };

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  const { dir } = useI18n();
  const isRtl = dir === "rtl";

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      // The toast's row follows it by itself: icon, text, and the button at the far end.
      dir={dir}
      // At the top, below the panel's header: the bottom edge is where the
      // composer's Send button and the phone's bar are.
      position={isRtl ? "top-left" : "top-right"}
      offset={TOP_OFFSET}
      mobileOffset={{ top: `calc(env(safe-area-inset-top, 0px) + ${TOP_OFFSET.top})` }}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg rtl:text-right",
          title: "rtl:text-right",
          description: "group-[.toast]:text-muted-foreground rtl:text-right",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster, toast };
