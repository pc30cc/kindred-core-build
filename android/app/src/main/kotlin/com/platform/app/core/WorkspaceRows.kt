package com.platform.app.core

/**
 * What holds the rows of the workspace it is bound to for as long as the app
 * runs, whichever tab is open.
 */
interface WorkspaceRows {
    /**
     * The operator has no workspace any more: its rows leave the screen and
     * the memory, and nothing brings more of them, an answer still on its way
     * included. False when there was none to leave.
     */
    fun unbind(): Boolean
}
