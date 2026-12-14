package __PACKAGE__

import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowInsets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.RootViewUtil
import com.facebook.react.uimanager.UIManagerHelper
import java.lang.ref.WeakReference

/** The activity and a modal have separate React roots and IME insets. */
class PocketKeyboardInsets(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {
  // All access, including invalidation, runs on the UI queue.
  private val sessions = mutableMapOf<Int, WindowObserver>()

  override fun getName() = "PocketKeyboardInsets"

  @ReactMethod
  fun observe(tag: Int, id: Int) {
    reactApplicationContext.runOnUiQueueThread {
      sessions.remove(id)?.dispose()
      val observer = WindowObserver(id)
      sessions[id] = observer
      observer.start(tag)
    }
  }

  @ReactMethod
  fun stopObserving(id: Int) {
    reactApplicationContext.runOnUiQueueThread { sessions.remove(id)?.dispose() }
  }

  override fun invalidate() {
    reactApplicationContext.runOnUiQueueThread {
      sessions.values.forEach { it.dispose() }
      sessions.clear()
    }
    super.invalidate()
  }

  private inner class WindowObserver(private var session: Int) :
      ViewTreeObserver.OnGlobalLayoutListener, ViewTreeObserver.OnPreDrawListener,
      View.OnAttachStateChangeListener {
    private var anchor: WeakReference<View>? = null
    private var pendingMount: Choreographer.FrameCallback? = null
    private var observedInsets: WindowInsets? = null
    private var previousTop: Double? = null
    private var previousVisibleWithoutBottomInset = false
    private val location = IntArray(2)

    fun start(tag: Int) = resolveAnchor(tag, session, retriesLeft = 4)

    private fun resolveAnchor(tag: Int, id: Int, retriesLeft: Int) {
      if (session != id) return
      pendingMount = null
      val view = try {
        UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, tag)?.resolveView(tag)
      } catch (_: RuntimeException) {
        // Fabric may have committed the JS ref before mounting the native view.
        null
      }
      if (view == null) {
        // Only retry the initial lookup. A route that went away must not keep scheduling frames.
        if (retriesLeft > 0) {
          val retry = Choreographer.FrameCallback { resolveAnchor(tag, id, retriesLeft - 1) }
          pendingMount = retry
          Choreographer.getInstance().postFrameCallback(retry)
        } else {
          sessions.remove(id)
        }
        return
      }
      anchor = WeakReference(view)
      view.addOnAttachStateChangeListener(this)
      if (view.isAttachedToWindow) onViewAttachedToWindow(view)
    }

    override fun onViewAttachedToWindow(view: View) {
      view.viewTreeObserver.addOnGlobalLayoutListener(this)
      view.viewTreeObserver.addOnPreDrawListener(this)
      updateKeyboardTop()
    }

    override fun onViewDetachedFromWindow(view: View) {
      val observer = view.viewTreeObserver
      if (observer.isAlive) {
        observer.removeOnGlobalLayoutListener(this)
        observer.removeOnPreDrawListener(this)
      }
      observedInsets = null
      previousVisibleWithoutBottomInset = false
      previousTop = null
    }

    override fun onGlobalLayout() = updateKeyboardTop()

    override fun onPreDraw(): Boolean {
      // Floating IMEs can appear or dock without changing the window's layout.
      val frameChanged = anchor?.get()?.rootWindowInsets != observedInsets
      if (previousTop == null || frameChanged) updateKeyboardTop()
      return true
    }

    private fun updateKeyboardTop() {
      val view = anchor?.get() ?: return
      if (!view.isAttachedToWindow) return
      val decor = view.rootView
      if (decor.height <= 0) return
      val insets = ViewCompat.getRootWindowInsets(decor) ?: return
      observedInsets = decor.rootWindowInsets
      val ime = WindowInsetsCompat.Type.ime()
      val imeVisible = insets.isVisible(ime)
      val bottom = insets.getInsets(ime).bottom
      val visibleWithoutBottomInset = imeVisible && bottom == 0
      val top = if (imeVisible && bottom > 0) {
        val root = RootViewUtil.getRootView(view) as? View ?: return
        if (root.height <= 0) return
        // measure().pageY is relative to the React root. Both locations below
        // are in this window, even if it occupies the lower half of the display.
        decor.getLocationInWindow(location)
        val keyboardY = location[1] + decor.height - bottom
        root.getLocationInWindow(location)
        val localY = (keyboardY - location[1]).coerceIn(0, root.height)
        localY.toDouble() / root.resources.displayMetrics.density
      } else {
        -1.0 // Hidden or floating with no bottom occlusion.
      }
      if (previousTop == top && previousVisibleWithoutBottomInset == visibleWithoutBottomInset) return
      if (!reactApplicationContext.hasActiveReactInstance()) return
      previousTop = top
      previousVisibleWithoutBottomInset = visibleWithoutBottomInset
      reactApplicationContext.emitDeviceEvent("pocketKeyboardInsets", Arguments.createMap().apply {
        putInt("session", session)
        putDouble("top", top)
        putBoolean("visibleWithoutBottomInset", visibleWithoutBottomInset)
      })
    }

    fun dispose() {
      session = 0
      pendingMount?.let { Choreographer.getInstance().removeFrameCallback(it) }
      pendingMount = null
      anchor?.get()?.let { view ->
        view.removeOnAttachStateChangeListener(this)
        if (view.isAttachedToWindow) onViewDetachedFromWindow(view)
      }
      anchor = null
      observedInsets = null
      previousVisibleWithoutBottomInset = false
      previousTop = null
    }
  }
}
