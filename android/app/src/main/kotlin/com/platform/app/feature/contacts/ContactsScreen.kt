package com.platform.app.feature.contacts

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.platform.app.core.model.Contact
import com.platform.app.core.model.VisitorProfile
import com.platform.app.i18n.Format
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.ui.A11y
import com.platform.app.ui.components.Avatar
import com.platform.app.ui.components.EmptyState
import com.platform.app.ui.components.ErrorState
import com.platform.app.ui.components.HeaderIconButton
import com.platform.app.ui.components.LargeTitleHeader
import com.platform.app.ui.components.LatinText
import com.platform.app.ui.components.PullIndicator
import com.platform.app.ui.components.SearchField
import com.platform.app.ui.components.SearchState
import com.platform.app.ui.components.SkeletonList
import com.platform.app.ui.components.bidiContent
import com.platform.app.ui.components.pullable
import com.platform.app.ui.components.rowTextAlign
import com.platform.app.ui.design.Radius
import com.platform.app.ui.design.Size
import com.platform.app.ui.design.Space
import com.platform.app.ui.design.AppType

/**
 * The address book.
 *
 * Same chrome as the inbox on purpose — a large title, a tonal magnifier that
 * brings a field down into the list, pull to refresh with the expressive
 * indicator — because it is the same kind of screen and an operator
 * switching tabs should not have to learn a second set of gestures.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactsScreen(
    state: ContactsState,
    language: Language,
    onOpen: (Contact) -> Unit,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(),
    intel: Map<String, VisitorProfile> = emptyMap(),
    refreshing: Boolean = false,
    search: SearchState? = null,
    onRefresh: () -> Unit = {},
    onRetry: () -> Unit = {},
) {
    Column(modifier.fillMaxSize()) {
        LargeTitleHeader(Str.tabContacts(language)) {
            if (search != null) {
                HeaderIconButton(
                    icon = Icons.Filled.Search,
                    contentDescription = Str.search(language),
                    onClick = { search.toggle() },
                    modifier = Modifier.testTag(A11y.CONTACTS_SEARCH),
                )
            }
        }

        AnimatedVisibility(
            visible = search != null && search.isVisible,
            enter = fadeIn() + expandVertically(),
            exit = fadeOut() + shrinkVertically(),
        ) {
            if (search != null) SearchField(state = search, prompt = Str.search(language))
        }

        val pullState = rememberPullToRefreshState()
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = onRefresh,
            state = pullState,
            indicator = { PullIndicator(pullState, refreshing) },
            modifier = Modifier.weight(1f),
        ) {
            when (state) {
                // Grey rows rather than a spinner: the shape of the answer is
                // known before the answer is, so nothing jumps when it lands.
                is ContactsState.Loading -> SkeletonList(
                    Modifier.fillMaxSize().padding(contentPadding),
                )

                is ContactsState.Failed -> ErrorState(
                    title = if (state.offline) Str.offlineTitle(language) else StrAndroid.loadFailedTitle(language),
                    body = state.message,
                    retryLabel = Str.retry(language),
                    onRetry = onRetry,
                )

                is ContactsState.Loaded -> if (state.contacts.isEmpty()) {
                    val searching = search?.text?.isNotBlank() == true
                    EmptyState(
                        // A different icon and a different sentence for the
                        // two empties: "nobody has written in yet" and "your
                        // search found nobody" are not the same news.
                        icon = if (searching) Icons.Filled.Search else Icons.Filled.Person,
                        title = if (searching) {
                            Str.noResults(language)
                        } else {
                            Str.contactsEmptyTitle(language)
                        },
                        body = if (searching) null else Str.contactsEmptyBody(language),
                        modifier = Modifier.pullable().testTag(A11y.CONTACTS_EMPTY),
                    )
                } else {
                    LazyColumn(
                        Modifier.fillMaxSize().testTag(A11y.CONTACTS_LIST),
                        contentPadding = PaddingValues(
                            top = Space.xs + contentPadding.calculateTopPadding(),
                            bottom = Space.lg + contentPadding.calculateBottomPadding(),
                        ),
                    ) {
                        items(state.contacts, key = { it.id }) { contact ->
                            if (contact.locked) {
                                LockedContactRow(contact.id, language, Modifier.animateItem())
                            } else {
                                ContactRow(
                                    contact = contact,
                                    language = language,
                                    profile = intel[contact.id],
                                    modifier = Modifier.animateItem(),
                                ) { onOpen(contact) }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * A contact in the list: avatar, name, and the best second identifier we have.
 *
 * The same rounded row as the inbox's, without dividers — the rows are
 * separated by their own shape when pressed and by space the rest of the
 * time. The second line is left out entirely rather than drawn blank, so a
 * row never carries an empty line — which on a list of anonymous visitors
 * would be most of them.
 */
@Composable
private fun ContactRow(
    contact: Contact,
    language: Language,
    profile: VisitorProfile?,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val name = Format.contactName(
        name = contact.name,
        email = contact.email,
        visitorCode = contact.visitorCode,
        language = language,
    )
    val secondary = contact.email?.takeIf { it.isNotBlank() }
        ?: contact.phone?.takeIf { it.isNotBlank() }

    Row(
        modifier
            .fillMaxWidth()
            .padding(horizontal = Space.sm, vertical = 1.dp)
            .clip(RoundedCornerShape(Radius.xl))
            .clickable(onClick = onClick)
            .testTag(A11y.contactRow(contact.id))
            .heightIn(min = Size.rowMinHeight + 8.dp)
            .padding(horizontal = Space.md, vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Same size and same rule as an inbox row, deliberately: a visitor
        // is the same person on both screens and has to look it.
        Avatar(
            name = name,
            imageUrl = contact.avatarUrl,
            size = Size.avatarLarge * 0.68f,
            os = profile?.device?.os,
            device = profile?.device?.device,
            countryCode = profile?.geo?.countryCode,
        )
        Column(Modifier.weight(1f).padding(start = Space.lg)) {
            Text(
                name,
                style = AppType.titleMediumEmphasized.bidiContent(),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth(),
            )
            if (secondary != null) {
                // An address or a number is an LTR string in every
                // language: read right-to-left, `operator@example.com`
                // puts the domain first.
                LatinText(
                    secondary,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    // Forced LTR would otherwise align it left and leave
                    // the address stranded under a right-aligned name.
                    align = rowTextAlign(),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

/**
 * A contact over the plan's limit, as the dashboard shows it: a lock, that it
 * is locked and why, and nothing to open.
 */
@Composable
private fun LockedContactRow(id: String, language: Language, modifier: Modifier = Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .testTag(A11y.contactRow(id))
            .semantics(mergeDescendants = true) {}
            .heightIn(min = Size.rowMinHeight + 8.dp)
            .padding(horizontal = Space.sm + Space.md, vertical = Space.sm + 1.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(Size.avatarLarge * 0.68f)
                .clip(CircleShape)
                .background(MaterialTheme.colorScheme.surfaceContainerHighest),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Filled.Lock,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
        Column(Modifier.weight(1f).padding(start = Space.lg)) {
            Text(
                Str.contactLocked(language),
                style = AppType.titleMediumEmphasized,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                Str.contactLockedReason(language),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
