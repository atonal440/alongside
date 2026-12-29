package com.atonal440.alongside.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FloatingToolbarDefaults
import androidx.compose.material3.HorizontalFloatingToolbar
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.atonal440.alongside.data.Project
import com.atonal440.alongside.domain.QuickAddDraft
import com.atonal440.alongside.domain.repeatDraft
import com.atonal440.alongside.domain.INBOX
import com.atonal440.alongside.domain.on
import com.atonal440.alongside.domain.onlyProject
import com.atonal440.alongside.domain.NapChoice
import com.atonal440.alongside.ui.components.AppIcons
import com.atonal440.alongside.ui.screens.DetailScreen
import com.atonal440.alongside.ui.screens.EditSession
import com.atonal440.alongside.ui.screens.EditTaskOverlay
import com.atonal440.alongside.ui.screens.FiltersSheet
import com.atonal440.alongside.ui.screens.ListScreen
import com.atonal440.alongside.ui.screens.NapSheet
import com.atonal440.alongside.ui.screens.ProjectActions
import com.atonal440.alongside.ui.screens.ProjectScreen
import com.atonal440.alongside.ui.screens.ProjectSheet
import com.atonal440.alongside.ui.screens.ProjectsScreen
import com.atonal440.alongside.ui.screens.QuickAddSheet
import com.atonal440.alongside.ui.screens.ReviewActions
import com.atonal440.alongside.ui.screens.ReviewScreen
import com.atonal440.alongside.ui.screens.RoutinesScreen
import com.atonal440.alongside.ui.screens.SeriesSheet
import com.atonal440.alongside.ui.screens.SavedFilterSheet
import com.atonal440.alongside.ui.screens.SettingsScreen
import com.atonal440.alongside.ui.screens.TagsScreen
import com.atonal440.alongside.ui.screens.ViewActions
import com.atonal440.alongside.ui.theme.LocalColors
import com.atonal440.alongside.ui.theme.Type
import kotlinx.coroutines.launch

/** [project] as it was when the form opened, so that only what is changed here is sent; null for a new one that starts inside [parentId]. */
private data class ProjectForm(val project: Project?, val parentId: String?)

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun AlongsideApp(vm: AppViewModel) {
    val c = LocalColors.current
    val settings by vm.settings.collectAsStateWithLifecycle()
    val board by vm.board.collectAsStateWithLifecycle()
    val chosenFilter by vm.filter.collectAsStateWithLifecycle()
    val filter = remember(chosenFilter, board) { chosenFilter.on(board.ws) }
    LaunchedEffect(board.ws) { vm.follow(board.ws) }
    val tab by vm.tab.collectAsStateWithLifecycle()
    val detail by vm.detail.collectAsStateWithLifecycle()
    val openProjects by vm.project.collectAsStateWithLifecycle()
    val showTags by vm.showTags.collectAsStateWithLifecycle()
    val showReview by vm.showReview.collectAsStateWithLifecycle()
    val showSettings by vm.showSettings.collectAsStateWithLifecycle()
    val newTaskRequested by vm.newTaskRequested.collectAsState()
    val needsAttention by vm.needsAttention.collectAsStateWithLifecycle()
    val theme by vm.theme.collectAsStateWithLifecycle()

    var filtersOpen by remember { mutableStateOf(false) }
    var editingFilter by remember { mutableStateOf<String?>(null) }
    // A sync can put a filter this app can't read under the open sheet, which must not come back with the next one.
    LaunchedEffect(filter.query == null) { if (filter.query == null) filtersOpen = false }
    var newTaskOpen by remember { mutableStateOf(false) }
    /** What New task starts filled in with, when it is opened to make a task repeat. */
    var newTaskDraft by remember { mutableStateOf<QuickAddDraft?>(null) }
    var napFor by remember { mutableStateOf<String?>(null) }
    var seriesFor by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<EditSession?>(null) }
    var projectForm by remember { mutableStateOf<ProjectForm?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(newTaskRequested) {
        if (newTaskRequested) { newTaskDraft = null; newTaskOpen = true; vm.newTaskRequested.value = false }
    }
    LaunchedEffect(Unit) {
        vm.undo.collect { item ->
            scope.launch {
                snackbar.currentSnackbarData?.dismiss()
                val result = snackbar.showSnackbar("Done: ${item.title}", actionLabel = "Undo", duration = SnackbarDuration.Short)
                if (result == SnackbarResult.ActionPerformed) vm.undoComplete(item)
            }
        }
    }
    LaunchedEffect(Unit) {
        vm.messages.collect { message -> scope.launch { snackbar.showSnackbar(message) } }
    }

    BackHandler(enabled = detail.isNotEmpty() || openProjects.isNotEmpty() || showTags || showReview || showSettings || tab != Tab.Tasks) { vm.back() }

    if (!settings.isConfigured) {
        val syncedAtMillis by vm.syncedAtMillis.collectAsStateWithLifecycle()
        SettingsScreen(settings, syncedAtMillis, firstRun = true, onSave = vm::saveSettings, onClose = {})
        return
    }

    val spatialSpec = MaterialTheme.motionScheme.defaultSpatialSpec<androidx.compose.ui.unit.IntOffset>()
    val scaleInSpec = MaterialTheme.motionScheme.defaultSpatialSpec<Float>()
    val scaleOutSpec = MaterialTheme.motionScheme.fastSpatialSpec<Float>()
    val effectsSpec = MaterialTheme.motionScheme.defaultEffectsSpec<Float>()
    val fastEffectsSpec = MaterialTheme.motionScheme.fastEffectsSpec<Float>()

    Box(Modifier.fillMaxSize().background(c.ground)) {
        // Content fills edge-to-edge underneath the floating navigation dock.
        Box(Modifier.fillMaxSize().statusBarsPadding()) {
            AnimatedContent(
                targetState = tab,
                transitionSpec = {
                    val dir = if (targetState.ordinal >= initialState.ordinal) 1 else -1
                    (slideInHorizontally(spatialSpec) { dir * it / 10 } + fadeIn(fastEffectsSpec)) togetherWith
                        (slideOutHorizontally(spatialSpec) { -dir * it / 10 } + fadeOut(fastEffectsSpec))
                },
                label = "tab",
            ) { currentTab ->
                when (currentTab) {
                    Tab.Tasks -> {
                        val sync by vm.sync.collectAsStateWithLifecycle()
                        ListScreen(
                            board = board, filter = filter, name = settings.name, sync = sync,
                            onRefresh = { vm.refresh() }, onSearch = { vm.search(it) },
                            onOpenFilters = { filtersOpen = true }, onOpenTask = vm::open, onComplete = { vm.complete(it) },
                            onOpenSettings = { vm.openSettings(true) }, onOpenTags = { vm.openTags(true) },
                            views = ViewActions(
                                onQuickView = { vm.quickView(it) },
                                onOpen = { vm.openFilter(it) },
                                onSave = { vm.saveFilterChanges() },
                                onDiscard = { vm.discardFilterChanges() },
                                onEdit = { editingFilter = it },
                                onChange = { vm.setQuery(it) },
                            ),
                        )
                    }
                    Tab.Projects -> ProjectsScreen(
                        board, onOpenProject = vm::openProject, onOpenInbox = vm::showInbox,
                        onReopenProject = { vm.reopenProject(it) }, onNewProject = { projectForm = ProjectForm(null, null) },
                    )
                    Tab.Routines -> RoutinesScreen(board, onOpenTask = vm::open, onOpenSeries = { seriesFor = it })
                }
            }
        }

        // Expressive floating navigation dock + vibrant morphing New Task FAB.
        ExpressiveBottomDock(
            tab = tab,
            onSelect = vm::selectTab,
            onNewTask = { newTaskDraft = null; newTaskOpen = true },
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(horizontal = 16.dp, vertical = 14.dp),
        )

        AnimatedContent(
            targetState = openProjects.lastOrNull(),
            transitionSpec = {
                (slideInHorizontally(spatialSpec) { it / 3 } + fadeIn(effectsSpec)) togetherWith
                    (slideOutHorizontally(spatialSpec) { it / 3 } + fadeOut(fastEffectsSpec))
            },
            label = "project",
        ) { projectId ->
            if (projectId != null) {
                Box(Modifier.fillMaxSize()) {
                    ProjectScreen(
                        board, projectId,
                        ProjectActions(
                            onBack = { vm.back() },
                            onOpenProject = vm::openProject,
                            onEdit = { projectForm = board.ws.project(projectId)?.let { ProjectForm(it, null) } },
                            onAddSubproject = { projectForm = ProjectForm(null, projectId) },
                            onMove = { vm.moveProject(projectId, it) },
                            onArchive = { vm.archiveProject(projectId) },
                            onReopen = { vm.reopenProject(it) },
                            onDelete = { vm.deleteProject(projectId) },
                            onOpenTask = vm::open,
                            onComplete = { vm.complete(it) },
                            onOpenSeries = { seriesFor = it },
                        ),
                    )
                    Box(Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(16.dp)) {
                        ExpressiveNewTaskFab(onClick = { newTaskDraft = null; newTaskOpen = true })
                    }
                }
            }
        }

        AnimatedContent(
            targetState = detail.lastOrNull(),
            transitionSpec = {
                (slideInHorizontally(spatialSpec) { it / 3 } + scaleIn(scaleInSpec, initialScale = 0.96f) + fadeIn(effectsSpec)) togetherWith
                    (slideOutHorizontally(spatialSpec) { it / 3 } + scaleOut(scaleOutSpec, targetScale = 0.96f) + fadeOut(fastEffectsSpec))
            },
            label = "detail",
        ) { taskId ->
            if (taskId != null) {
                DetailScreen(
                    board = board, taskId = taskId,
                    onBack = { vm.back() }, onOpenTask = vm::open,
                    onComplete = { id -> vm.complete(id); if (id == taskId) vm.back() },
                    onToggleFocus = { vm.toggleFocus(taskId, it) },
                    onNap = { napFor = taskId },
                    onWake = { vm.wake(taskId) },
                    onSomeday = { vm.nap(taskId, NapChoice.Someday); vm.back() },
                    onDelete = { vm.delete(taskId) },
                    onSkip = { vm.skipOccurrence(taskId, finish = it) },
                    onEditSeries = { seriesFor = it },
                    // A new session starts a fresh draft, so one already open is never replaced.
                    onEdit = { section -> if (editing == null) board.ws.task(taskId)?.let { editing = EditSession(it, section) } },
                    onReopen = { vm.reopen(taskId) },
                    onAddSubtask = { vm.addSubtask(taskId, it) },
                    onMoveSubtask = { id, by -> vm.moveSubtask(id, by) },
                    onDetach = { vm.detachSubtask(taskId) },
                    onRepeat = { board.ws.task(taskId)?.let { newTaskDraft = repeatDraft(it, board.ws); newTaskOpen = true } },
                    onUseSteps = { id, steps -> vm.setSeriesSteps(id, steps) },
                )
            }
        }

        EditTaskOverlay(
            session = editing,
            board = board,
            onSave = vm::editTask,
            onCreateProject = { vm.createProject(it) },
            onDismiss = { editing = null },
        )

        AnimatedContent(
            targetState = showSettings,
            transitionSpec = {
                (slideInHorizontally(spatialSpec) { it / 3 } + fadeIn(effectsSpec)) togetherWith
                    (slideOutHorizontally(spatialSpec) { it / 3 } + fadeOut(fastEffectsSpec))
            },
            label = "settings",
        ) { visible ->
            if (visible) {
                val syncedAtMillis by vm.syncedAtMillis.collectAsStateWithLifecycle()
                SettingsScreen(
                    settings, syncedAtMillis, firstRun = false, onSave = vm::saveSettings, onClose = { vm.openSettings(false) },
                    needsAttention = needsAttention, onReview = { vm.openReview(true) },
                    theme = theme, onTheme = vm::setTheme,
                )
            }
        }

        AnimatedVisibility(
            visible = showReview,
            enter = slideInHorizontally(spatialSpec) { it / 3 } + fadeIn(effectsSpec),
            exit = slideOutHorizontally(spatialSpec) { it / 3 } + fadeOut(fastEffectsSpec),
        ) {
            ReviewScreen(
                needsAttention, board.ws,
                ReviewActions(
                    onRetry = { id, parts -> vm.retryRefused(id, parts) },
                    onDiscard = { vm.discardRefused(it) },
                    onRetryAll = { seen, parts -> vm.retryNeedsAttention(seen, parts) },
                    onDiscardAll = { vm.discardNeedsAttention(it) },
                    onClose = { vm.openReview(false) },
                ),
            )
        }

        AnimatedVisibility(
            visible = showTags,
            enter = slideInHorizontally(spatialSpec) { it / 3 } + fadeIn(effectsSpec),
            exit = slideOutHorizontally(spatialSpec) { it / 3 } + fadeOut(fastEffectsSpec),
        ) {
            TagsScreen(board, onShow = vm::showTag, onSave = vm::saveTag, onDelete = vm::deleteTag, onClose = { vm.openTags(false) })
        }

        AnimatedVisibility(
            visible = newTaskOpen,
            enter = slideInVertically(spatialSpec) { it / 2 } + fadeIn(effectsSpec),
            exit = slideOutVertically(spatialSpec) { it / 2 } + fadeOut(fastEffectsSpec),
        ) {
            QuickAddSheet(
                board = board,
                // The project on show, or the one the task list is narrowed to. Nothing new goes in an archived or deleted one.
                initialProject = (openProjects.lastOrNull() ?: filter.query?.onlyProject.takeIf { tab == Tab.Tasks })
                    ?.takeIf { it == INBOX || (board.ws.project(it) != null && !board.ws.isHidden(it)) },
                quickAdd = vm.quickAdd,
                onCreate = { d, onCreated -> vm.create(d, onCreated) },
                onUndoCreate = { vm.delete(it) },
                onCreateProject = { vm.createProject(it) },
                onDismiss = { newTaskOpen = false },
                initialDraft = newTaskDraft,
            )
        }

        // Above the dock normally; while New task is open its composer owns the bottom (and moves with the keyboard),
        // so messages show just under its top bar instead of covering the input.
        SnackbarHost(
            snackbar,
            if (newTaskOpen) {
                Modifier
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp)
                    .padding(top = 64.dp)
            } else {
                Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 96.dp)
            },
        ) { data ->
            Snackbar(
                data,
                containerColor = c.noteBg,
                contentColor = c.noteFg,
                actionColor = c.lime,
                shape = RoundedCornerShape(20.dp),
            )
        }
    }

    filter.query?.takeIf { filtersOpen }?.let { query ->
        FiltersSheet(
            board, query,
            onApply = { vm.setQuery(it); filtersOpen = false },
            onSave = { title, it -> vm.createFilter(title, it); filtersOpen = false },
            onDismiss = { filtersOpen = false },
        )
    }
    editingFilter?.let(board.ws::filter)?.let { saved ->
        SavedFilterSheet(
            saved, board.ws.savedFilters,
            onRename = { vm.renameFilter(saved.id, it) },
            onMove = { vm.moveFilter(saved.id, it) },
            onDelete = { vm.deleteFilter(saved.id) },
            onDismiss = { editingFilter = null },
        )
    }
    board.ws.duty(seriesFor)?.let { duty ->
        SeriesSheet(
            duty, board.ws,
            stopped = board.ws.isStopped(duty),
            onSave = { initial, draft -> vm.editSeries(duty.id, initial, draft) },
            onStatus = { vm.setSeriesStatus(duty.id, it) },
            onNext = { from, notBefore, next -> vm.setSeriesNext(duty.id, from, notBefore, next) },
            onStartEarly = { vm.startSeriesEarly(duty.id, it) },
            onDismiss = { seriesFor = null },
        )
    }
    projectForm?.let { form ->
        val project = form.project
        // One deleted elsewhere while its form is up has nothing left to change.
        if (project == null || board.ws.project(project.id) != null) {
            ProjectSheet(
                board.ws, project, form.parentId,
                onSave = { title, parentId ->
                    if (project == null) vm.createProject(title, parentId, open = true) else vm.updateProject(project.id, title, parentId, project.title, project.parent_id)
                    projectForm = null
                },
                onDismiss = { projectForm = null },
            )
        }
    }
    napFor?.let { id ->
        NapSheet(onPick = { choice -> vm.nap(id, choice); napFor = null; vm.back() }, onDismiss = { napFor = null })
    }
}

/**
 * M3 Expressive floating navigation dock: a vibrant dark-ink [HorizontalFloatingToolbar] holding
 * the three top-level tabs right beside a spring-morphing peach FAB for quick task capture.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ExpressiveBottomDock(
    tab: Tab,
    onSelect: (Tab) -> Unit,
    onNewTask: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = LocalColors.current
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        HorizontalFloatingToolbar(
            expanded = true,
            colors = FloatingToolbarDefaults.vibrantFloatingToolbarColors(
                toolbarContainerColor = c.nav,
                toolbarContentColor = c.noteFg,
            ),
            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 6.dp),
            expandedShadowElevation = 10.dp,
            collapsedShadowElevation = 6.dp,
            shape = CircleShape,
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                DockTabItem(AppIcons.Tasks, "Tasks", tab == Tab.Tasks) { onSelect(Tab.Tasks) }
                DockTabItem(AppIcons.Folder, "Projects", tab == Tab.Projects) { onSelect(Tab.Projects) }
                DockTabItem(AppIcons.Repeat, "Routines", tab == Tab.Routines) { onSelect(Tab.Routines) }
            }
        }
        ExpressiveNewTaskFab(onClick = onNewTask)
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DockTabItem(icon: ImageVector, label: String, selected: Boolean, onClick: () -> Unit) {
    val c = LocalColors.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.93f else 1f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "tabScale",
    )
    val bg by animateColorAsState(
        targetValue = if (selected) c.navPill else Color.Transparent,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "tabBg",
    )
    val fg by animateColorAsState(
        targetValue = if (selected) c.lime else c.noteMuted,
        animationSpec = MaterialTheme.motionScheme.fastEffectsSpec(),
        label = "tabFg",
    )
    val corner by animateDpAsState(
        targetValue = if (pressed) 14.dp else 26.dp,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "tabCorner",
    )

    Surface(
        onClick = onClick,
        modifier = Modifier
            .scale(scale)
            .width(78.dp)
            .height(52.dp)
            .semantics {
                this.selected = selected
                role = Role.Tab
            },
        shape = RoundedCornerShape(corner),
        color = bg,
        contentColor = fg,
        interactionSource = interaction,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Icon(icon, null, Modifier.size(20.dp), tint = fg)
            Text(
                label,
                style = Type.tag.copy(
                    fontSize = 11.sp,
                    lineHeight = 13.sp,
                    fontWeight = if (selected) Type.tag.fontWeight else Type.label.fontWeight,
                ),
                color = if (selected) c.noteFg else c.noteMuted,
                maxLines = 1,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ExpressiveNewTaskFab(onClick: () -> Unit) {
    val c = LocalColors.current
    val haptic = LocalHapticFeedback.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val corner by animateDpAsState(
        targetValue = if (pressed) 14.dp else 22.dp,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "fabCorner",
    )
    val scale by animateFloatAsState(
        targetValue = if (pressed) 0.92f else 1f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "fabScale",
    )

    Surface(
        onClick = {
            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            onClick()
        },
        modifier = Modifier
            .scale(scale)
            .size(64.dp)
            .semantics {
                contentDescription = "New task"
                role = Role.Button
            },
        shape = RoundedCornerShape(corner),
        color = c.peach,
        contentColor = c.onPeach,
        shadowElevation = 10.dp,
        interactionSource = interaction,
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(AppIcons.Plus, null, Modifier.size(28.dp), tint = c.onPeach)
        }
    }
}
