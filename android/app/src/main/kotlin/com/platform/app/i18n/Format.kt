package com.platform.app.i18n

import android.icu.text.DateFormat
import android.icu.text.NumberFormat
import android.icu.text.RelativeDateTimeFormatter
import android.icu.util.Calendar
import android.icu.util.ULocale
import com.platform.app.core.AppBrand
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

/**
 * Dates, numbers and names, for every screen.
 *
 * Everything here goes through `android.icu` rather than `java.text`, and the
 * reason is the calendar. **A Persian operator reads Persian dates** — ۲۷
 * شهریور, not ۱۸ سپتامبر. That is a different calendar, not a different set of
 * month names, so taking the device's Gregorian calendar and merely changing
 * its locale would give Persian *words* over Gregorian *dates*, which is worse
 * than either on its own. `java.time` has no Persian chronology;
 * `android.icu` has had one since API 24, which is exactly this app's minimum.
 *
 * The clock stays the device's. The operator is where they are.
 */
object Format {

    // MARK: - Locales

    /**
     * The locale a date should be *read* in.
     *
     * ICU already defaults `fa` to the Persian calendar, but it is named here
     * anyway: a default that is depended on and not stated is a default that
     * changes in a library upgrade and takes a year to notice. And it is not
     * always the one wanted: RESPOK's Persian is Gregorian ([calendarTag]).
     */
    private fun calendarLocale(language: Language): ULocale = ULocale(calendarTag(language))

    /**
     * The locale tag, with its calendar, that every date in [language] is
     * written in — here and in the analytics charts (`AnalyticsFormat`).
     *
     * Persian is the Persian (Jalali) calendar for the Iranian edition. For RESPOK, the
     * International edition, Persian is only right-to-left text: its dates
     * are Gregorian in Persian digits, as on its desktop apps. Gregorian has
     * to be named outright, because ICU's default for `fa` is the Persian
     * calendar.
     */
    fun calendarTag(language: Language, jalali: Boolean = AppBrand.jalaliDates): String = when (language) {
        Language.FA -> if (jalali) "fa-IR-u-ca-persian" else "fa-IR-u-ca-gregory"
        Language.EN -> "en-US"
        Language.TR -> "tr-TR"
    }

    // MARK: - Numbers

    /**
     * Numbers in the reader's own digits.
     *
     * Kotlin's own interpolation always produces Latin digits, so a count
     * built with `"$n"` lands as "2" in the middle of a Persian sentence.
     * Anything a person reads as a quantity comes through here instead.
     */
    fun number(value: Int, language: Language): String =
        integerFormat(language).format(value.toLong())

    fun number(value: Long, language: Language): String =
        integerFormat(language).format(value)

    /**
     * An amount the platform keeps in Rial, as people read it: in Toman for
     * the Iranian edition, as plain IRR for RESPOK — the web panel's
     * `formatAmountForEdition` (src/lib/money.ts). Money is grouped; a count
     * is not. The Toman amount is set apart, so the number and its word keep
     * their own order inside a value laid out left to right.
     */
    fun rial(amount: Long, language: Language, asToman: Boolean = !AppBrand.isRespok): String {
        val grouped = NumberFormat.getIntegerInstance(calendarLocale(language))
        return if (asToman) {
            "\u2068${grouped.format(Math.round(amount / 10.0))} ${Str.toman(language)}\u2069"
        } else {
            "${grouped.format(amount)} IRR"
        }
    }

    /** One decimal place, in the locale's digits and with its decimal mark. */
    private fun decimal(value: Double, language: Language): String =
        decimalFormat(language).format(value)

    // MARK: - Timestamps

    /**
     * The timestamp on a list row: a time for today, "yesterday" for
     * yesterday, a weekday inside the last week, a date beyond that.
     *
     * This is the convention Mail and Messages use, and it is what lets
     * someone scan a column of timestamps without reading any of them closely.
     */
    fun listTimestamp(
        instant: Instant?,
        language: Language,
        now: Instant = Instant.now(),
    ): String {
        if (instant == null) return ""
        val locale = calendarLocale(language)
        val then = calendarAt(instant, locale)
        val today = calendarAt(now, locale)

        return when {
            isSameDay(then, today) -> pattern(instant, "jmm", locale)
            isYesterday(then, today, locale) ->
                // A relative word beats "Tue" when it is the day before.
                relative(language, RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
            within(then, today, days = 6) -> pattern(instant, "EEE", locale)
            then.get(Calendar.YEAR) == today.get(Calendar.YEAR) -> pattern(instant, "dMMM", locale)
            else -> pattern(instant, "dMMMyy", locale)
        }
    }

    /** The header that separates one day of a transcript from the next. */
    fun dayHeader(
        instant: Instant,
        language: Language,
        now: Instant = Instant.now(),
    ): String {
        val locale = calendarLocale(language)
        val then = calendarAt(instant, locale)
        val today = calendarAt(now, locale)

        if (isSameDay(then, today)) {
            return relative(language, RelativeDateTimeFormatter.Direction.THIS, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
        }
        if (isYesterday(then, today, locale)) {
            return relative(language, RelativeDateTimeFormatter.Direction.LAST, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
        }
        val template = if (then.get(Calendar.YEAR) == today.get(Calendar.YEAR)) {
            "EEEEdMMMM"
        } else {
            "dMMMMyyyy"
        }
        return pattern(instant, template, locale)
    }

    /** A calendar date with its year, in the language's own calendar: «۵ مهر ۱۴۰۵». */
    fun fullDate(instant: Instant, language: Language): String =
        pattern(instant, "dMMMMyyyy", calendarLocale(language))

    /**
     * A moment ahead: the time alone when it is today, the date and the time
     * otherwise — when maintenance is expected to end, as the Mac says it.
     */
    fun timeOrDateTime(
        instant: Instant,
        language: Language,
        now: Instant = Instant.now(),
    ): String {
        val locale = calendarLocale(language)
        val template = if (isSameDay(calendarAt(instant, locale), calendarAt(now, locale))) "jmm" else "dMMMMjmm"
        return pattern(instant, template, locale)
    }

    /** The clock time under a chat bubble. */
    fun bubbleTime(instant: Instant?, language: Language): String {
        if (instant == null) return ""
        return pattern(instant, "jmm", calendarLocale(language))
    }

    // MARK: - Durations

    /**
     * A call length, as `mm:ss` or `h:mm:ss`.
     *
     * The shape is fixed — a duration is read as a clock rather than as a
     * sentence, "4:05" lands faster than "4 minutes 5 seconds", and a column
     * of them lines up — but the digits are the reader's own. A phone set to
     * Persian counts a call in ۰۰:۴۰, and so does this.
     */
    fun duration(seconds: Int, language: Language): String {
        val clamped = maxOf(0, seconds)
        val hours = clamped / 3600
        val minutes = (clamped % 3600) / 60
        val secs = clamped % 60
        // Padded on both sides, which is what `formatCallDuration` in
        // `src/lib/systemMessageText.ts` does — a call summary has to read
        // identically in the app and in the console.
        return if (hours > 0) {
            clock(listOf(hours, minutes, secs), padFirst = true, language = language)
        } else {
            clock(listOf(minutes, secs), padFirst = true, language = language)
        }
    }

    /**
     * The number beside a voice note: `m:ss`, minutes unpadded.
     *
     * Deliberately not [duration]. The console has two clocks and they differ
     * on purpose — `clockTime` in the attachment view leaves the minutes
     * unpadded for a recording, while `formatCallDuration` pads both fields
     * for a call summary. A three-second note reads "0:03" on every phone
     * anyone has used.
     */
    fun voiceTime(seconds: Double, language: Language): String {
        val total = maxOf(0, seconds.toInt())
        return clock(listOf(total / 60, total % 60), padFirst = false, language = language)
    }

    /**
     * A wall-clock time the server stores as `HH:mm`, in the reader's digits.
     *
     * Deliberately not a locale time format: this is a setting the operator
     * typed, and 22:00 has to read back as 22:00 rather than as 10:00 PM in
     * one language and ۲۲:۰۰ in another. Only the digits change.
     *
     * Anything that is not `HH:mm` comes back untouched — the server enforces
     * the shape, and inventing a time for a malformed value would hide the
     * problem rather than show it.
     */
    fun clockLabel(value: String, language: Language): String {
        val parts = value.split(':')
        if (parts.size != 2) return value
        val hours = parts[0].toIntOrNull() ?: return value
        val minutes = parts[1].toIntOrNull() ?: return value
        if (hours !in 0..23 || minutes !in 0..59) return value
        return clock(listOf(hours, minutes), padFirst = true, language = language)
    }

    /**
     * An opening time the server stores as `HH:mm`, as a sign on a door
     * reads it: the hour unpadded, the minutes padded — "9:00", «۹:۰۰».
     * Anything that is not `HH:mm` comes back untouched, as in [clockLabel].
     */
    fun openingTime(value: String, language: Language): String {
        val parts = value.split(':')
        if (parts.size != 2) return value
        val hours = parts[0].toIntOrNull() ?: return value
        val minutes = parts[1].toIntOrNull() ?: return value
        if (hours !in 0..24 || minutes !in 0..59) return value
        return clock(listOf(hours, minutes), padFirst = false, language = language)
    }

    /**
     * The day part of a moment ahead, for "we're back ‹day› at ‹time›":
     * null for later today, "tomorrow", a weekday inside the coming week,
     * a date beyond that. The time is [bubbleTime]'s.
     */
    fun comingDay(
        instant: Instant,
        language: Language,
        now: Instant = Instant.now(),
    ): String? {
        val locale = calendarLocale(language)
        val then = calendarAt(instant, locale)
        val today = calendarAt(now, locale)
        if (isSameDay(then, today)) return null
        val tomorrow = Calendar.getInstance(locale).apply {
            timeInMillis = today.timeInMillis
            add(Calendar.DAY_OF_YEAR, 1)
        }
        if (isSameDay(then, tomorrow)) {
            return relative(language, RelativeDateTimeFormatter.Direction.NEXT, RelativeDateTimeFormatter.AbsoluteUnit.DAY)
        }
        val weekAhead = today.timeInMillis + 6 * 86_400_000L
        return pattern(instant, if (then.timeInMillis < weekAhead) "EEEE" else "dMMMM", locale)
    }

    /**
     * A time zone as a person names it — "Iran Time", «وقت ایران» — or its
     * IANA id when the platform has no name for it.
     */
    fun zoneName(id: String, language: Language): String = runCatching {
        val zone = android.icu.util.TimeZone.getTimeZone(id)
        // An id ICU does not know comes back as "Etc/Unknown", not as a failure.
        if (zone.id == android.icu.util.TimeZone.UNKNOWN_ZONE_ID) null
        else zone.getDisplayName(false, android.icu.util.TimeZone.GENERIC_LOCATION, calendarLocale(language))
    }.getOrNull()?.takeIf { it.isNotBlank() } ?: id

    /** How long a call has been running, as a call timer reads it. */
    fun callDuration(start: Instant, now: Instant, language: Language): String {
        val total = maxOf(0L, now.epochSecond - start.epochSecond).toInt()
        val hours = total / 3600
        return if (hours > 0) {
            clock(listOf(hours, (total / 60) % 60, total % 60), padFirst = false, language = language)
        } else {
            clock(listOf(total / 60, total % 60), padFirst = true, language = language)
        }
    }

    /**
     * Joins clock fields with a colon, zero-padding in the locale's own digits.
     *
     * Padding has to happen in the localised digits rather than before them:
     * `"%02d".format(5)` gives "05", and swapping the glyphs afterwards is
     * exactly the kind of string surgery that breaks on the next locale.
     */
    private fun clock(fields: List<Int>, padFirst: Boolean, language: Language): String {
        val zero = number(0, language)
        return fields.mapIndexed { index, value ->
            val text = number(value, language)
            if ((index > 0 || padFirst) && text.length < 2) zero + text else text
        }.joinToString(":")
    }

    // MARK: - Sizes and names

    /**
     * A file size the way a person reads one.
     *
     * Same thresholds and rounding as `humanSize` in
     * `src/components/inbox/MessageAttachmentView.tsx`, so an attachment reads
     * the same in the app and in the console — with the digits and the unit
     * word in the reader's own language.
     */
    fun fileSize(bytes: Long, language: Language): String = when {
        bytes < 1024 -> "${number(bytes, language)} ${Str.unitBytes(language)}"
        bytes < 1024 * 1024 ->
            "${number(Math.round(bytes / 1024.0), language)} ${Str.unitKilobytes(language)}"
        else -> {
            val mb = bytes / (1024.0 * 1024.0)
            // One decimal below 10 MB, none above — "12.3 MB" reads no better
            // than "12 MB" and takes more room in a card.
            val text = if (mb < 10) decimal(mb, language) else number(Math.round(mb), language)
            "$text ${Str.unitMegabytes(language)}"
        }
    }

    /**
     * What to call a contact who may have given us nothing.
     *
     * Falls back through name → email local part → the stable visitor code,
     * and only then to a generic word, so two anonymous visitors are still
     * told apart on screen.
     */
    fun contactName(
        name: String?,
        email: String?,
        visitorCode: String?,
        language: Language,
    ): String {
        // Older anonymous contacts carry the literal "Visitor" as a name (the
        // server's ANON_CONTACT_NAME): no name, as the dashboard reads it.
        if (!name.isNullOrBlank() && !name.trim().equals("visitor", ignoreCase = true)) return name
        if (!email.isNullOrEmpty()) {
            val at = email.indexOf('@')
            return if (at > 0) email.substring(0, at) else email
        }
        if (!visitorCode.isNullOrEmpty()) {
            return "${Str.unknownVisitor(language)} $visitorCode"
        }
        return Str.unknownVisitor(language)
    }

    /** Collapses a message body to a single scannable preview line. */
    fun preview(body: String?): String =
        body?.replace('\n', ' ')?.replace('\r', ' ')?.trim().orEmpty()

    // MARK: - The caches
    //
    // A list row formats a date every time it is laid out, so a scrolling
    // inbox would otherwise build a formatter per row per frame. ICU
    // formatters are safe to share once configured; only the maps need
    // guarding, and ConcurrentHashMap does that.

    private val patternCache = ConcurrentHashMap<String, DateFormat>()
    private val integerCache = ConcurrentHashMap<String, NumberFormat>()
    private val decimalCache = ConcurrentHashMap<String, NumberFormat>()

    private fun pattern(instant: Instant, template: String, locale: ULocale): String {
        // The zone is part of the key: a formatter takes the device's zone
        // when it is built and keeps it, so an operator who lands in another
        // city would otherwise read every time in the one they left. Asked
        // for fresh on each call — the calendar arithmetic above already is.
        val zone = java.util.TimeZone.getDefault().id
        val format = patternCache.getOrPut("$template|$locale|$zone") {
            DateFormat.getPatternInstance(template, locale).apply {
                timeZone = android.icu.util.TimeZone.getTimeZone(zone)
            }
        }
        // `Date(millis)` rather than `Date.from(instant)`: the latter is an
        // API 26 static, and core-library desugaring covers `java.time` — not
        // additions to `java.util.Date`. This compiles on 24 because the
        // constructor always existed.
        return synchronized(format) { format.format(java.util.Date(instant.toEpochMilli())) }
    }

    private fun integerFormat(language: Language): NumberFormat =
        integerCache.getOrPut(language.code) {
            NumberFormat.getIntegerInstance(calendarLocale(language)).apply {
                // A count is not a measurement: "1,024 conversations" is a
                // grouping separator doing no work in a badge.
                isGroupingUsed = false
            }
        }

    private fun decimalFormat(language: Language): NumberFormat =
        decimalCache.getOrPut(language.code) {
            NumberFormat.getInstance(calendarLocale(language)).apply {
                isGroupingUsed = false
                minimumFractionDigits = 1
                maximumFractionDigits = 1
            }
        }

    // MARK: - Calendar arithmetic

    private fun calendarAt(instant: Instant, locale: ULocale): Calendar =
        Calendar.getInstance(locale).apply { timeInMillis = instant.toEpochMilli() }

    private fun isSameDay(a: Calendar, b: Calendar): Boolean =
        a.get(Calendar.ERA) == b.get(Calendar.ERA) &&
            a.get(Calendar.YEAR) == b.get(Calendar.YEAR) &&
            a.get(Calendar.DAY_OF_YEAR) == b.get(Calendar.DAY_OF_YEAR)

    private fun isYesterday(then: Calendar, today: Calendar, locale: ULocale): Boolean {
        val yesterday = Calendar.getInstance(locale).apply {
            timeInMillis = today.timeInMillis
            add(Calendar.DAY_OF_YEAR, -1)
        }
        return isSameDay(then, yesterday)
    }

    private fun within(then: Calendar, today: Calendar, days: Int): Boolean {
        val cutoff = today.timeInMillis - days * 86_400_000L
        return then.timeInMillis > cutoff
    }

    private fun relative(
        language: Language,
        direction: RelativeDateTimeFormatter.Direction,
        unit: RelativeDateTimeFormatter.AbsoluteUnit,
    ): String = RelativeDateTimeFormatter.getInstance(calendarLocale(language))
        .format(direction, unit)
}
