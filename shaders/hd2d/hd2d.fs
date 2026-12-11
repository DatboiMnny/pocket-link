/* HD-2D Diorama, Pocket Link (MPL-2.0 like the rest of the emulator shaders).
   Input: the smooth upscaled frame from OmniScale (pass 0). texSize is the GBA frame size,
   so 1.0/texSize is one GBA pixel in texture coordinates. */
varying vec2 texCoord;
uniform sampler2D tex;
uniform vec2 texSize;
uniform vec2 outputSize;
uniform float depthBlur;
uniform float bloom;
uniform float grade;

vec3 tap(vec2 uv) { return texture2D(tex, clamp(uv, 0.0, 1.0)).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

void main() {
	vec2 uv = texCoord;
	vec2 px = 1.0 / texSize;
	vec3 base = tap(uv);
	// screen position, 0,0 = top left (the last pass draws with y = 0 at the bottom)
	vec2 sp = vec2(uv.x, 1.0 - uv.y);

	// Depth of field: the top of the screen is "far away" and goes soft, the middle and
	// bottom (player, text boxes) stay sharp.
	float far = smoothstep(0.5, 0.0, sp.y);
	float r = depthBlur * far * far * 4.5;
	vec3 col = base;
	if (r > 0.05) {
		vec3 acc = base;
		for (int i = 0; i < 12; i++) {
			float fi = float(i);
			float a = fi * 2.39996;
			float d = sqrt((fi + 0.5) / 12.0) * r;
			acc += tap(uv + vec2(cos(a), sin(a)) * d * px);
		}
		col = acc / 13.0;
	}

	// Wide neighbourhood: bloom from bright areas, a soft haze, and local contrast.
	vec3 wide = vec3(0.0);
	vec3 glow = vec3(0.0);
	for (int i = 0; i < 12; i++) {
		float fi = float(i);
		float a = fi * 2.39996 + 0.7;
		float d = (1.5 + 4.5 * sqrt((fi + 0.5) / 12.0));
		vec3 s = tap(uv + vec2(cos(a), sin(a)) * d * px);
		wide += s;
		// colourful highlights glow more than plain white (text boxes stay readable)
		float sat = max(s.r, max(s.g, s.b)) - min(s.r, min(s.g, s.b));
		glow += max(s - vec3(0.72), vec3(0.0)) * (0.35 + sat);
	}
	wide /= 12.0;
	glow /= 12.0;
	col += (col - wide) * 0.35;                                // local contrast: things look raised
	col = 1.0 - (1.0 - col) * (1.0 - wide * 0.04 * bloom);     // gentle haze
	col += glow * vec3(1.0, 0.93, 0.80) * 1.6 * bloom;         // warm bloom

	// Colour grading: richer colour, cool shadows, warm highlights, soft S-curve.
	vec3 g = col;
	float l = luma(g);
	g = mix(vec3(l), g, 1.22);
	g = mix(g * vec3(0.93, 0.98, 1.05), g * vec3(1.06, 1.01, 0.92), smoothstep(0.15, 0.85, l));
	g = clamp(g, 0.0, 1.0);
	g = mix(g, g * g * (3.0 - 2.0 * g), 0.30);
	// soft sunlight from the top left, darker corners
	g *= 1.0 + 0.06 * (1.0 - clamp(length(sp - vec2(0.2, -0.1)) / 1.1, 0.0, 1.0));
	vec2 v = (sp - 0.5) * vec2(1.0, 1.25);
	g *= mix(1.0, smoothstep(0.95, 0.30, length(v)), 0.45);
	col = mix(col, g, grade);

	gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
