package com.platform.app.feature.email

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.annotation.RequiresApi
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.foundation.background
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.platform.app.core.model.EmailAttachmentView
import com.platform.app.core.model.EmailThreadSummary
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrEmail
import com.platform.app.ui.A11y
import com.platform.app.ui.components.ErrorState
import com.platform.app.ui.components.LoadingIndicator
import com.platform.app.ui.design.Space
import java.io.ByteArrayInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** How a reply is addressed. */
enum class EmailReplyMode { REPLY, REPLY_ALL, FORWARD }

/**
 * One email thread, read the way the Windows app reads it.
 *
 * The whole thread is one white page ([EmailReader]): the subject, the
 * newest mail open under who sent it, when and to whom, and the earlier ones
 * folded below it, each a line that opens with a tap. A mail is shown as
 * it was written — its own layout, colours, pictures and tables — rather than
 * as its words with the HTML taken out. Files are chips on the page that
 * open on the phone; links go to the browser. At the foot, Reply, Reply all
 * and Forward, which open the composer already addressed.
 */
@Composable
fun EmailThreadScreen(
    state: EmailThreadState,
    thread: EmailThreadSummary?,
    language: Language,
    modifier: Modifier = Modifier,
    mailbox: String? = null,
    onRetry: () -> Unit = {},
    onOpenAttachment: (EmailAttachmentView) -> Unit = {},
    onReply: ((EmailReplyMode) -> Unit)? = null,
    /** An inline picture's bytes and type, fetched for the page; null leaves it blank. */
    loadInline: (EmailAttachmentView) -> Pair<String, ByteArray>? = { null },
) {
    Column(modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            when (state) {
                is EmailThreadState.Loading -> MailLoading(StrEmail.openingMail(language), Modifier.fillMaxSize())

                is EmailThreadState.Failed -> ErrorState(
                    title = Str.offlineTitle(language),
                    body = state.message,
                    retryLabel = Str.retry(language),
                    onRetry = onRetry,
                )

                is EmailThreadState.Loaded -> {
                    // Built off the main thread, since a mail is as long as its
                    // sender made it. Read again in place, the page on screen
                    // stays until the new one is ready.
                    val page by key(thread?.id) {
                        produceState<String?>(null, state.messages, thread?.subject, mailbox, language) {
                            value = withContext(Dispatchers.Default) {
                                EmailReader.document(
                                    subject = thread?.subject,
                                    messages = state.messages,
                                    mailbox = mailbox,
                                    language = language,
                                    snippet = thread?.lastMessageSnippet,
                                )
                            }
                        }
                    }
                    val files = remember(state.messages) {
                        state.messages.flatMap { it.attachments.orEmpty() }.associateBy { it.id }
                    }
                    val document = page
                    if (document == null) {
                        MailLoading(StrEmail.openingMail(language), Modifier.fillMaxSize())
                    } else {
                        EmailReaderView(
                            document = document,
                            language = language,
                            onAttachment = { id -> files[id]?.let(onOpenAttachment) },
                            loadInline = { id -> files[id]?.let(loadInline) },
                            modifier = Modifier.fillMaxSize().testTag(A11y.EMAIL_THREAD),
                        )
                    }
                }
            }
        }
        if (onReply != null && state is EmailThreadState.Loaded) {
            ReplyBar(language, onReply)
        }
    }
}

/**
 * The page, in a WebView that can only draw.
 *
 * JavaScript is off, files and content URIs are off, no second window can
 * open, and nothing navigates inside it: a tapped link is handed to the
 * browser (or, for a file chip, to the app), and a navigation nobody tapped
 * — a mail trying to move the page by itself — goes nowhere.
 *
 * Android ends the page's renderer when it is short of memory, and the view
 * it leaves can never draw again: a new one takes its place. A page that
 * crashes its renderer is tried once more, and after that only when asked.
 */
@Composable
internal fun EmailReaderView(
    document: String,
    language: Language,
    onAttachment: (String) -> Unit,
    loadInline: (String) -> Pair<String, ByteArray>?,
    modifier: Modifier = Modifier,
) {
    val attachment by rememberUpdatedState(onAttachment)
    val inline by rememberUpdatedState(loadInline)
    // A long mail takes a moment to lay out after it arrives: the loader
    // stays until the page is drawn, not only until its data is here.
    var drawn by remember(document) { mutableStateOf(false) }
    val onDrawn by rememberUpdatedState { drawn = true }
    /** Counts the renderers lost: each new number is a new view. */
    var renderer by remember { mutableIntStateOf(0) }
    var crashes by remember(document) { mutableIntStateOf(0) }
    val onGone by rememberUpdatedState { crashed: Boolean ->
        drawn = false
        if (crashed) crashes++
        renderer++
    }
    if (crashes > RENDERER_CRASHES_MAX) {
        ErrorState(
            title = StrEmail.pageFailed(language),
            body = null,
            retryLabel = Str.retry(language),
            onRetry = { crashes = 0 },
            modifier = modifier,
        )
        return
    }
    Box(modifier) {
        key(renderer) {
            AndroidView(
                factory = { context ->
                    WebView(context).apply {
                        // White before the first frame too, so a dark theme does not
                        // flash black behind a mail that is about to be white.
                        setBackgroundColor(Color.WHITE)
                        settings.apply {
                            javaScriptEnabled = false
                            javaScriptCanOpenWindowsAutomatically = false
                            setSupportMultipleWindows(false)
                            allowFileAccess = false
                            allowContentAccess = false
                            domStorageEnabled = false
                            setGeolocationEnabled(false)
                            mediaPlaybackRequiresUserGesture = true
                            // Pinch to read a newsletter's small print closer.
                            builtInZoomControls = true
                            displayZoomControls = false
                            cacheMode = WebSettings.LOAD_DEFAULT
                        }
                        webViewClient = ReaderClient(
                            onAttachment = { attachment(it) },
                            loadInline = { inline(it) },
                            onDrawn = { onDrawn() },
                            onGone = { crashed -> onGone(crashed) },
                        )
                    }
                },
                update = { view ->
                    // Only a new page is loaded: recomposing for anything else would
                    // throw away the reader's scroll and every card they opened.
                    if (view.tag != document) {
                        view.tag = document
                        view.loadDataWithBaseURL(null, document, "text/html", "utf-8", null)
                    }
                },
                onRelease = { view ->
                    view.stopLoading()
                    view.destroy()
                },
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (!drawn) {
            // On the page's own white, so nothing flashes behind it.
            Box(Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.White), Alignment.Center) {
                LoadingIndicator()
            }
        }
    }
}

/** How often a page may crash its renderer and still be drawn again by itself. */
private const val RENDERER_CRASHES_MAX = 1

private class ReaderClient(
    private val onAttachment: (String) -> Unit,
    private val loadInline: (String) -> Pair<String, ByteArray>?,
    private val onDrawn: () -> Unit,
    private val onGone: (crashed: Boolean) -> Unit,
) : WebViewClient() {

    /** The page's first frame is on screen. */
    override fun onPageCommitVisible(view: WebView, url: String?) = onDrawn()

    /** And, for a page with nothing to commit early, when it has loaded. */
    override fun onPageFinished(view: WebView, url: String?) = onDrawn()

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url.toString()
        if (url.startsWith("${EmailReader.ATTACHMENT_SCHEME}:")) {
            EmailReader.attachmentIdOf(url)?.let(onAttachment)
            return true
        }
        val scheme = request.url.scheme?.lowercase()
        // Only a link somebody tapped leaves the app; a page that moves by
        // itself (a refresh, a redirect) is simply stopped.
        if (scheme in EXTERNAL && request.hasGesture()) {
            try {
                view.context.startActivity(
                    Intent(Intent.ACTION_VIEW, request.url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            } catch (_: ActivityNotFoundException) {
                // Nothing on the phone opens it: the tap does nothing, which
                // is better than the page trying and showing an error.
            }
        }
        return true
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (request.url.host != EmailReader.INLINE_HOST) return null
        val part = EmailReader.attachmentIdOf(request.url.toString())
            ?.let { id -> runCatching { loadInline(id) }.getOrNull() }
            ?: return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        return WebResourceResponse(part.first, null, ByteArrayInputStream(part.second))
    }

    /** A crashed renderer takes the page with it, not the app. Android calls it from 8.0 (API 26) on. */
    @RequiresApi(Build.VERSION_CODES.O)
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        onGone(detail.didCrash())
        return true
    }

    private companion object {
        val EXTERNAL = setOf("http", "https", "mailto", "tel")
    }
}

/** Reply, Reply all, Forward — the three ways a mail is answered. */
@Composable
private fun ReplyBar(language: Language, onReply: (EmailReplyMode) -> Unit) {
    Surface(color = MaterialTheme.colorScheme.surface, tonalElevation = 2.dp) {
        Row(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = Space.screenInset, vertical = Space.sm),
            horizontalArrangement = Arrangement.spacedBy(Space.sm),
        ) {
            FilledTonalButton(
                onClick = { onReply(EmailReplyMode.REPLY) },
                modifier = Modifier.weight(1f).testTag(A11y.EMAIL_REPLY),
            ) {
                Text(StrEmail.reply(language), maxLines = 1)
            }
            OutlinedButton(
                onClick = { onReply(EmailReplyMode.REPLY_ALL) },
                modifier = Modifier.weight(1f).testTag(A11y.EMAIL_REPLY_ALL),
            ) {
                Text(StrEmail.replyAll(language), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            OutlinedButton(
                onClick = { onReply(EmailReplyMode.FORWARD) },
                modifier = Modifier.weight(1f).testTag(A11y.EMAIL_FORWARD),
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowForward,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Text(StrEmail.forward(language), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = Space.xs))
            }
        }
    }
}
