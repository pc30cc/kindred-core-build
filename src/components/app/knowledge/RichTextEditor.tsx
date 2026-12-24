import { useEffect } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { hasPicture, isPictureOnly, linkAddress, tablesAsLines } from './pastedHtml';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold, Italic, UnderlineIcon, Heading2, Heading3, List, ListOrdered,
  Link2, Link2Off, Code2, Quote, Undo2, Redo2, Minus,
} from 'lucide-react';

/**
 * Knowledge Base article editor.
 *
 * Article `content` is stored and rendered as sanitized HTML everywhere it's
 * consumed (public help center: dangerouslySetInnerHTML; AI chunker: strips
 * HTML tags; Telegram: strips HTML tags to plain text) — so the editor has
 * to actually produce real HTML, not markdown text a human has to type by
 * hand. Tiptap (ProseMirror) gives a real WYSIWYG surface that outputs
 * exactly that.
 *
 * Both help centers keep only the tags and attributes shared/kbArticleHtml.ts
 * allows, so an extension that writes a new one (an image, a table, a
 * colour) needs it added there, or visitors never see it. Until it has them,
 * a pasted table is one line of text per row and a pasted picture is said to
 * be left out (pastedHtml.ts).
 */

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  /** 'auto': by what is written (a mail); an article has its own language. */
  dir?: 'ltr' | 'rtl' | 'auto';
  minHeightClassName?: string;
}

function ToolbarButton({
  onClick, active, disabled, title, children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`p-1.5 rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
        active ? 'bg-primary/15 text-primary' : 'hover:bg-card text-muted-foreground hover:text-foreground'
      }`}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const { t } = useTranslation();
  const name = (key: string) => t(`knowledgeBase.editor.toolbar.${key}` as TranslationKey);
  const setLink = () => {
    const previous = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt(name('linkPrompt'), previous || 'https://');
    if (url === null) return;
    if (!url.trim()) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    const inLink = editor.isActive('link');
    const href = linkAddress(url);
    // With nothing to carry the link, its address is its text, and a relative one says nothing on its own.
    const bare = editor.state.selection.empty && !inLink;
    if (!href || (bare && /^[/#]/.test(href))) {
      toast({ title: name('linkRefused'), description: name('linkRefusedHint'), variant: 'destructive' });
      return;
    }
    if (!bare) {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
      return;
    }
    editor.chain().focus().insertContent([
      { type: 'text', text: url.trim(), ...(editor.can().setLink({ href }) ? { marks: [{ type: 'link', attrs: { href } }] } : {}) },
      { type: 'text', text: ' ' },
    ]).run();
  };

  return (
    <div className="flex items-center gap-0.5 px-2 py-1.5 bg-secondary/50 border-b border-border flex-wrap">
      <ToolbarButton title={name('bold')} active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('italic')} active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('underline')} active={editor.isActive('underline')} onClick={() => editor.chain().focus().toggleUnderline().run()}>
        <UnderlineIcon className="w-4 h-4" />
      </ToolbarButton>
      <span className="w-px h-5 bg-border mx-1" />
      <ToolbarButton title={name('heading2')} active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
        <Heading2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('heading3')} active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>
        <Heading3 className="w-4 h-4" />
      </ToolbarButton>
      <span className="w-px h-5 bg-border mx-1" />
      <ToolbarButton title={name('bulletList')} active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <List className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('numberedList')} active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListOrdered className="w-4 h-4" />
      </ToolbarButton>
      <span className="w-px h-5 bg-border mx-1" />
      <ToolbarButton title={name('link')} active={editor.isActive('link')} onClick={setLink}>
        <Link2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('removeLink')} disabled={!editor.isActive('link')} onClick={() => editor.chain().focus().unsetLink().run()}>
        <Link2Off className="w-4 h-4" />
      </ToolbarButton>
      <span className="w-px h-5 bg-border mx-1" />
      <ToolbarButton title={name('codeBlock')} active={editor.isActive('codeBlock')} onClick={() => editor.chain().focus().toggleCodeBlock().run()}>
        <Code2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('quote')} active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quote className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('divider')} onClick={() => editor.chain().focus().setHorizontalRule().run()}>
        <Minus className="w-4 h-4" />
      </ToolbarButton>
      <span className="w-px h-5 bg-border mx-1" />
      <ToolbarButton title={name('undo')} disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
        <Undo2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton title={name('redo')} disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
        <Redo2 className="w-4 h-4" />
      </ToolbarButton>
    </div>
  );
}

export default function RichTextEditor({ value, onChange, placeholder, dir = 'ltr', minHeightClassName = 'min-h-[320px] sm:min-h-[420px]' }: RichTextEditorProps) {
  const { t } = useTranslation();
  /** Says that a picture is left out; true when there is nothing else to put in. */
  const leaveOutPicture = (data: DataTransfer | null): boolean => {
    if (!hasPicture(data)) return false;
    toast({ title: t('knowledgeBase.editor.toolbar.pictureRefused') });
    return isPictureOnly(data);
  };
  const editor = useEditor({
    extensions: [
      // Its own Link (which opens on a click) and Underline are off: the ones below are used.
      StarterKit.configure({ heading: { levels: [2, 3] }, link: false, underline: false }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true }),
      Placeholder.configure({ placeholder: placeholder || '' }),
    ],
    content: value,
    onUpdate: ({ editor: ed }) => onChange(ed.getHTML()),
    editorProps: {
      attributes: {
        class: `prose prose-sm dark:prose-invert max-w-none focus:outline-none px-4 py-3 ${minHeightClassName}`,
        dir,
      },
      transformPastedHTML: tablesAsLines,
      handlePaste: (_view, event) => leaveOutPicture(event.clipboardData),
      // Unhandled, the browser opens a dropped picture in place of the page.
      handleDrop: (_view, event) => leaveOutPicture(event.dataTransfer),
    },
  });

  // Keep the editor in sync when `value` changes from outside (e.g. loading
  // an existing article) without fighting the user's own typing — only
  // resets when the incoming value actually differs from current content.
  useEffect(() => {
    if (!editor) return;
    const current = editor.getHTML();
    if (value !== current) editor.commands.setContent(value || '', { emitUpdate: false });
  }, [value, editor]);

  if (!editor) return null;

  return (
    <div className="border border-border rounded-xl overflow-hidden bg-card">
      <Toolbar editor={editor} />
      <EditorContent editor={editor} />
    </div>
  );
}
