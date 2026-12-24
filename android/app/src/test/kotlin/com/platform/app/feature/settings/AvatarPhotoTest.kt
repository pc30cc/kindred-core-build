package com.platform.app.feature.settings

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

/**
 * A photo from the picker, as it goes up. Native graphics: what matters here
 * is the colour of the pixels in the file that is sent.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AvatarPhotoTest {

    private val resolver: ContentResolver
        get() = ApplicationProvider.getApplicationContext<Context>().contentResolver

    /** A blue square in the middle of a [side]-pixel picture, on [around]. */
    private fun picked(side: Int, around: Int): Uri {
        val picture = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        for (x in 0 until side) for (y in 0 until side) {
            val middle = x in side / 4 until side * 3 / 4 && y in side / 4 until side * 3 / 4
            picture.setPixel(x, y, if (middle) Color.BLUE else around)
        }
        val png = ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        val uri = Uri.parse("content://picked/$side/$around")
        shadowOf(resolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(png) }
        return uri
    }

    private fun prepared(uri: Uri): Bitmap {
        val ready = runBlocking { AvatarPhoto.prepare(resolver, uri) }!!
        assertEquals("image/jpeg", ready.contentType)
        return BitmapFactory.decodeByteArray(ready.bytes, 0, ready.bytes.size)
    }

    /** JPEG is not exact, so a colour is near enough. */
    private fun assertColour(expected: Int, actual: Int) {
        val far = maxOf(
            kotlin.math.abs(Color.red(expected) - Color.red(actual)),
            kotlin.math.abs(Color.green(expected) - Color.green(actual)),
            kotlin.math.abs(Color.blue(expected) - Color.blue(actual)),
        )
        assertTrue("expected ${Integer.toHexString(expected)}, was ${Integer.toHexString(actual)}", far < 24)
    }

    /** A JPEG has no transparency: what shows through is white, not black. */
    @Test
    fun `a transparent background becomes white`() {
        val sent = prepared(picked(side = 64, around = Color.TRANSPARENT))
        assertColour(Color.WHITE, sent.getPixel(4, 4))
        assertColour(Color.BLUE, sent.getPixel(32, 32))
    }

    @Test
    fun `and so does the background of one that is shrunk`() {
        val sent = prepared(picked(side = 700, around = Color.TRANSPARENT))
        assertEquals(AvatarPhoto.MAX_SIDE, sent.width)
        assertColour(Color.WHITE, sent.getPixel(20, 20))
        assertColour(Color.BLUE, sent.getPixel(256, 256))
    }

    @Test
    fun `a photo with no transparency keeps its own background`() {
        val sent = prepared(picked(side = 64, around = Color.RED))
        assertColour(Color.RED, sent.getPixel(4, 4))
        assertColour(Color.BLUE, sent.getPixel(32, 32))
    }
}
