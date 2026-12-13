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

/** Observe the chat window without replacing any insets listeners owned by React Native. */
class PocketKeyboardInsets(context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context),
    ViewTreeObserver.OnGlobalLayoutListener, ViewTreeObserver.OnPreDrawListener,
    View.OnAttachStateChangeListener {
  private var anchor: WeakReference<View>? = null
  private var session = 0
  private var pendingMount: Choreographer.FrameCallback? = null
  private var observedInsets: WindowInsets? = null
  private var previousTop: Double? = null
  private var imeVisible = false
  private val location = IntArray(2)

  override fun getName() = "PocketKeyboardInsets"

  @ReactMethod
  fun observe(tag: Int, id: Int) {
    reactApplicationContext.runOnUiQueueThread {
      clear()
      session = id
      resolveAnchor(tag, id, retriesLeft = 4)
    }
  }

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
    imeVisible = false
    previousTop = null
  }

  override fun onGlobalLayout() = updateKeyboardTop()

  override fun onPreDraw(): Boolean {
    // Gboard can resize an open IME without laying out the chat window again.
    // Follow floating keyboards too. They can dock without another show event.
    val frameChanged = imeVisible && anchor?.get()?.rootWindowInsets != observedInsets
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
    imeVisible = insets.isVisible(ime)
    val bottom = insets.getInsets(ime).bottom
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
    if (previousTop == top || !reactApplicationContext.hasActiveReactInstance()) return
    previousTop = top
    reactApplicationContext.emitDeviceEvent("pocketKeyboardInsets", Arguments.createMap().apply {
      putInt("session", session)
      putDouble("top", top)
    })
  }

  @ReactMethod
  fun stopObserving(id: Int) {
    reactApplicationContext.runOnUiQueueThread { if (session == id) clear() }
  }

  private fun clear() {
    session = 0
    pendingMount?.let { Choreographer.getInstance().removeFrameCallback(it) }
    pendingMount = null
    anchor?.get()?.let { view ->
      view.removeOnAttachStateChangeListener(this)
      if (view.isAttachedToWindow) onViewDetachedFromWindow(view)
    }
    anchor = null
    observedInsets = null
    imeVisible = false
    previousTop = null
  }

  override fun invalidate() {
    reactApplicationContext.runOnUiQueueThread { clear() }
    super.invalidate()
  }
}
