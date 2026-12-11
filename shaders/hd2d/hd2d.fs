/* HD-2D Diorama, Pocket Link (MPL-2.0 like the rest of the emulator shaders).
   Input: the smooth upscaled frame from OmniScale (pass 0). texSize is the GBA frame size,
   so 1.0/texSize is one GBA pixel in texture coordinates.

   The look: the map is seen through a tilted camera, like a model village. The far (top)
   side gets narrower and soft, the empty corners fade into sunny haze, buildings and trees
   cast soft shadows down and to the left, and colour is bright and warm. */
varying vec2 texCoord;
uniform sampler2D tex;
uniform vec2 texSize;
uniform vec2 outputSize;
uniform float tilt;
uniform float shadows;
uniform float depthBlur;
uniform float bloom;
uniform float grade;

// sample by screen position (0,0 = top left); the last pass draws with y = 0 at the bottom
// past the left/right edge the picture is mirrored, so the world seems to carry on
vec3 tapS(vec2 s) {
	float x = s.x < 0.0 ? -s.x : (s.x > 1.0 ? 2.0 - s.x : s.x);
	return texture2D(tex, vec2(clamp(x, 0.0, 1.0), 1.0 - clamp(s.y, 0.0, 1.0))).rgb;
}
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
// how much a pixel looks like part of a raised object: GBA sprites and buildings have dark outlines
float caster(vec3 c) { return smoothstep(0.36, 0.12, luma(c)); }

void main() {
	vec2 sp = vec2(texCoord.x, 1.0 - texCoord.y);
	vec2 px = 1.0 / texSize;

	// ---- tilted camera ----
	// each row is scaled around the centre: full width at the bottom, narrower toward the top
	float t = clamp(tilt, 0.0, 2.0);
	float rowScale = mix(1.0 - 0.16 * t, 1.0, sp.y);
	// gentle foreshortening: rows near the top hold a little more of the map
	float a = 0.07 * t;
	float sy = mix(sp.y, 1.0 - (1.0 - sp.y) * (1.0 - sp.y), a);
	vec2 ss = vec2(0.5 + (sp.x - 0.5) / rowScale, sy);
	// outside the picture (the corners at the top): the world continues into haze
	float outside = max(-ss.x, ss.x - 1.0) * texSize.x; // in GBA pixels
	float edge = smoothstep(0.0, 6.0, outside);

	vec3 base = tapS(ss);

	// ---- depth of field: the far side goes soft; the bottom (player, text boxes) stays sharp
	float far = smoothstep(0.55, 0.0, sp.y);
	float r = depthBlur * far * far * 4.0 + edge * 7.0;
	vec3 col = base;
	if (r > 0.05) {
		vec3 acc = base;
		for (int i = 0; i < 12; i++) {
			float fi = float(i);
			float an = fi * 2.39996;
			float d = sqrt((fi + 0.5) / 12.0) * r;
			acc += tapS(ss + vec2(cos(an), sin(an)) * d * px);
		}
		col = acc / 13.0;
	}

	// ---- cast shadows: light from the top right, so a pixel is shaded when something
	// outlined sits up and to the right of it. Long soft taps give a soft shadow.
	float castSh = 0.0;
	for (int i = 1; i <= 5; i++) {
		float d = float(i) * 1.1;
		castSh += caster(tapS(ss + vec2(d, -d * 0.8) * px)) * (1.15 - float(i) * 0.15);
	}
	castSh = clamp(castSh / 3.0, 0.0, 1.0);
	// contact shadow: darkness right around a pixel (bases of trees, walls, the player)
	float occ = 0.0;
	occ += caster(tapS(ss + vec2(0.0, -1.5) * px));
	occ += caster(tapS(ss + vec2(1.5, 0.0) * px));
	occ += caster(tapS(ss + vec2(-1.5, 0.0) * px));
	occ += caster(tapS(ss + vec2(0.0, -3.0) * px));
	occ *= 0.25;
	float selfDark = caster(base);
	// keep white text boxes and the text on them clean
	float paper = smoothstep(0.78, 0.92, luma(base));
	float shade = (castSh * 0.45 + occ * 0.16) * (1.0 - selfDark) * (1.0 - paper) * shadows;
	col *= 1.0 - shade;

	// ---- wide neighbourhood: bloom, haze, local contrast so things look raised
	vec3 wide = vec3(0.0);
	vec3 glow = vec3(0.0);
	for (int i = 0; i < 12; i++) {
		float fi = float(i);
		float an = fi * 2.39996 + 0.7;
		float d = (1.5 + 4.5 * sqrt((fi + 0.5) / 12.0));
		vec3 s = tapS(ss + vec2(cos(an), sin(an)) * d * px);
		wide += s;
		float sat = max(s.r, max(s.g, s.b)) - min(s.r, min(s.g, s.b));
		glow += max(s - vec3(0.76), vec3(0.0)) * (0.25 + sat * 0.6);
	}
	wide /= 12.0;
	glow /= 12.0;
	col += (col - wide) * 0.30 * (1.0 - paper);
	col += glow * vec3(1.0, 0.95, 0.82) * 1.1 * bloom;

	// ---- colour: bright and fresh, warm light, cool soft shadows
	vec3 g = col;
	float l = luma(g);
	g = mix(vec3(l), g, 1.10);
	g = mix(g * vec3(0.90, 0.98, 1.06), g * vec3(1.05, 1.02, 0.94), smoothstep(0.12, 0.8, l));
	g = clamp(g, 0.0, 1.0);
	g = mix(g, g * g * (3.0 - 2.0 * g), 0.18);
	g = g * 0.94 + 0.05;                                   // lifted, airy blacks
	// sunlight from the top left
	g *= 1.0 + 0.10 * (1.0 - clamp(length(sp - vec2(0.15, -0.15)) / 1.2, 0.0, 1.0));
	col = mix(col, g, grade);

	// far haze: the top of the scene and the corners fade into a pale sunny sky colour
	vec3 hazeCol = vec3(0.86, 0.93, 0.95);
	float haze = far * far * 0.16 * t + edge * 0.45;
	col = mix(col, hazeCol, clamp(haze, 0.0, 1.0));
	// soft vignette at the bottom corners only (the top already fades out)
	vec2 v = (sp - vec2(0.5, 0.35)) * vec2(1.0, 1.1);
	col *= mix(1.0, smoothstep(1.0, 0.45, length(v)), 0.30 * grade);

	gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
