<?php

namespace WebYar\Whmcs;

/**
 * Shaping untrusted text before it leaves WHMCS: markup stripped, control
 * characters removed, whitespace collapsed, length bounded. Web Yar sanitizes
 * again on arrival; this keeps payloads small and removes obvious markup at
 * the source.
 */
final class Text
{
    /** Elements a page shows inside the line: the text around them stays one word. */
    const INLINE_ELEMENTS = 'a|abbr|b|bdi|bdo|big|cite|code|del|dfn|em|font|i|ins|kbd|label|mark|q|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr';

    public static function clean($value, $max)
    {
        if ($value === null) {
            return null;
        }
        $text = html_entity_decode(self::withoutTags((string) $value), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $text = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $text);
        $text = trim(preg_replace('/\s+/u', ' ', (string) $text));
        if ($text === '') {
            return null;
        }
        if (function_exists('mb_strlen') && mb_strlen($text, 'UTF-8') > $max) {
            return mb_substr($text, 0, $max, 'UTF-8') . '…';
        }
        if (!function_exists('mb_strlen') && strlen($text) > $max) {
            return substr($text, 0, $max) . '…';
        }
        return $text;
    }

    /**
     * strip_tags() that keeps what the page shows: a line break, list item or
     * table cell separates its text from the next ("2<br>4 GB" is "2 4 GB",
     * never "24 GB"), and a "<" that starts no tag ("<10ms") stays text.
     */
    private static function withoutTags($html)
    {
        $html = preg_replace('#<(?!/?[a-z]|[!?])#i', '&lt;', $html);
        $html = preg_replace('#<(?=/?[a-z])(?!/?(?:' . self::INLINE_ELEMENTS . ')\b)#i', ' <', (string) $html);
        return strip_tags((string) $html);
    }

    /** A WHMCS DATE/DATETIME, or null for its "no date" 0000-00-00. */
    public static function date($value)
    {
        $value = (string) $value;
        if ($value === '' || strpos($value, '0000-00-00') === 0) {
            return null;
        }
        return preg_match('/^\d{4}-\d{2}-\d{2}/', $value) ? $value : null;
    }

    /**
     * MySQL returns DECIMAL columns as strings ("99.00") and they are passed
     * on exactly as stored. A driver that returns a PHP number instead is
     * formatted to two decimals rather than guessed at.
     */
    public static function amount($value)
    {
        if ($value === null) {
            return null;
        }
        $string = is_int($value) || is_float($value) ? number_format((float) $value, 2, '.', '') : trim((string) $value);
        return preg_match('/^-?\d+(\.\d+)?$/', $string) ? $string : null;
    }

    /**
     * A WHMCS row id as a plain decimal string. Many WHMCS id columns are
     * INT ZEROFILL, which MySQL returns padded ("0000000102"); the same id
     * must read "102" whichever column or driver it came from.
     */
    public static function id($value)
    {
        return (string) (int) $value;
    }

    public static function today()
    {
        // WHMCS stores dates in its own configured timezone, which is PHP's default here.
        return date('Y-m-d', Platform::now());
    }
}
