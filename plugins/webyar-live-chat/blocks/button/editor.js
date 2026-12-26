( function ( blocks, blockEditor, element, i18n ) {
	var el = element.createElement;
	blocks.registerBlockType( 'webyar-live-chat/button', {
		icon: 'format-chat',
		edit: function ( props ) {
			return el(
				'div',
				blockEditor.useBlockProps( { className: 'wp-block-button' } ),
				el( blockEditor.RichText, {
					tagName: 'span',
					className: 'wp-block-button__link wp-element-button',
					'aria-label': i18n.__( 'Button text', 'webyar-live-chat' ),
					placeholder: i18n.__( 'Chat with us', 'webyar-live-chat' ),
					value: props.attributes.label,
					allowedFormats: [],
					withoutInteractiveFormatting: true,
					onChange: function ( label ) {
						props.setAttributes( { label: label } );
					},
				} )
			);
		},
		save: function () {
			return null;
		},
	} );
} )( window.wp.blocks, window.wp.blockEditor, window.wp.element, window.wp.i18n );
