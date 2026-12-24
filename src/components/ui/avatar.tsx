import * as React from "react";
import * as AvatarPrimitive from "@radix-ui/react-avatar";

import { cn } from "@/lib/utils";

/**
 * Whether the photo that stood here was taken out (removed, not replaced).
 * Radix keeps "loaded" from the last photo then, and shows no fallback.
 */
const PhotoGone = React.createContext<{ gone: boolean; setGone: (gone: boolean) => void }>({
  gone: false,
  setGone: () => undefined,
});

const Avatar = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Root>
>(({ className, ...props }, ref) => {
  const [gone, setGone] = React.useState(false);
  const photo = React.useMemo(() => ({ gone, setGone }), [gone]);
  return (
    <PhotoGone.Provider value={photo}>
      <AvatarPrimitive.Root
        ref={ref}
        data-slot="avatar"
        className={cn("relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full", className)}
        {...props}
      />
    </PhotoGone.Provider>
  );
});
Avatar.displayName = AvatarPrimitive.Root.displayName;

const AvatarImage = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Image>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Image>
>(({ className, ...props }, ref) => {
  const { setGone } = React.useContext(PhotoGone);
  React.useLayoutEffect(() => {
    setGone(false);
    return () => setGone(true);
  }, [setGone]);
  return (
    <AvatarPrimitive.Image
      ref={ref}
      className={cn("aspect-square h-full w-full object-cover", className)}
      {...props}
    />
  );
});
AvatarImage.displayName = AvatarPrimitive.Image.displayName;

const AvatarFallback = React.forwardRef<
  React.ElementRef<typeof AvatarPrimitive.Fallback>,
  React.ComponentPropsWithoutRef<typeof AvatarPrimitive.Fallback>
>(({ className, delayMs, asChild, ...props }, ref) => {
  const { gone } = React.useContext(PhotoGone);
  const shared = {
    ref,
    "data-slot": "avatar-fallback",
    className: cn("flex h-full w-full items-center justify-center rounded-full bg-muted", className),
    ...props,
  };
  if (gone && !asChild) return <span {...shared} />;
  return <AvatarPrimitive.Fallback delayMs={delayMs} asChild={asChild} {...shared} />;
});
AvatarFallback.displayName = AvatarPrimitive.Fallback.displayName;

export { Avatar, AvatarImage, AvatarFallback };
