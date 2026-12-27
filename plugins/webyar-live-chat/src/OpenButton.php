<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * A button that opens the chat, as a block and as a shortcode. It is a link to
 * Frontend::HASH in the theme's own button style, and is left out where the
 * chat is not shown.
 */
final class OpenButton {

	const SHORTCODE = 'webyar_chat_button';

	public function register(): void {
		add_action( 'init', array( $this, 'init' ) );
	}

	public function init(): void {
		add_shortcode( self::SHORTCODE, array( $this, 'shortcode' ) );
		register_block_type( WEBYAR_LIVE_CHAT_DIR . 'blocks/button', array( 'render_callback' => array( $this, 'block' ) ) );
		wp_set_script_translations( 'webyar-live-chat-button-editor-script', 'webyar', WEBYAR_LIVE_CHAT_DIR . 'languages' );
	}

	/** @param mixed $attributes Shortcode attributes ('' when none are written). */
	public function shortcode( $attributes ): string {
		$attributes = shortcode_atts( array( 'label' => '' ), is_array( $attributes ) ? $attributes : array(), self::SHORTCODE );
		return self::link( (string) $attributes['label'] );
	}

	/** @param mixed $attributes Block attributes. */
	public function block( $attributes ): string {
		$link = self::link( is_array( $attributes ) && is_string( $attributes['label'] ?? null ) ? $attributes['label'] : '' );
		if ( '' === $link ) {
			return '';
		}
		$wrapper = array( 'class' => 'wp-block-button' );
		if ( 'center' === ( $attributes['align'] ?? '' ) ) {
			$wrapper['style'] = 'text-align:center';
		}
		return sprintf( '<div %s>%s</div>', get_block_wrapper_attributes( $wrapper ), $link );
	}

	private static function link( string $label ): string {
		if ( ! Frontend::is_shown() ) {
			return '';
		}
		// The button's look: block themes load it only where a core button is.
		wp_enqueue_style( 'wp-block-button' );
		$label = trim( wp_strip_all_tags( $label ) );
		return sprintf(
			'<a class="wp-block-button__link wp-element-button webyar-chat-button" role="button" href="%s">%s</a>',
			esc_attr( Frontend::HASH ),
			esc_html( '' !== $label ? $label : __( 'Chat with us', 'webyar' ) )
		);
	}
}
