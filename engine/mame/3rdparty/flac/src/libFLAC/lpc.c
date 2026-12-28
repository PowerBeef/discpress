/* libFLAC - Free Lossless Audio Codec library
 * Copyright (C) 2000-2009  Josh Coalson
 * Copyright (C) 2011-2023  Xiph.Org Foundation
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 *
 * - Redistributions of source code must retain the above copyright
 * notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 * notice, this list of conditions and the following disclaimer in the
 * documentation and/or other materials provided with the distribution.
 *
 * - Neither the name of the Xiph.org Foundation nor the names of its
 * contributors may be used to endorse or promote products derived from
 * this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR
 * CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 * PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 * LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 * NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

#ifdef HAVE_CONFIG_H
#  include <config.h>
#endif

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "FLAC/assert.h"
#include "FLAC/format.h"
#include "share/compat.h"
#include "private/bitmath.h"
#include "private/lpc.h"
#include "private/macros.h"
#include "flac_libm.h" /* Discpress: the same log in every build (engine/libm) */
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

#if !defined(NDEBUG) || defined FLAC__OVERFLOW_DETECT || defined FLAC__OVERFLOW_DETECT_VERBOSE
#include <stdio.h>
#endif

/* OPT: #undef'ing this may improve the speed on some architectures */
#define FLAC__LPC_UNROLLED_FILTER_LOOPS

#ifndef FLAC__INTEGER_ONLY_LIBRARY

#if defined(_MSC_VER) && (_MSC_VER < 1800)
#include <float.h>
static inline long int lround(double x) {
	return (long)(x + _copysign(0.5, x));
}
#elif !defined(HAVE_LROUND) && defined(__GNUC__)
static inline long int lround(double x) {
	return (long)(x + __builtin_copysign(0.5, x));
}
/* If this fails, we are in the presence of a mid 90's compiler, move along... */
#endif

void FLAC__lpc_window_data(const FLAC__int32 in[], const FLAC__real window[], FLAC__real out[], uint32_t data_len)
{
	uint32_t i;
	for(i = 0; i < data_len; i++)
		out[i] = in[i] * window[i];
}

void FLAC__lpc_window_data_wide(const FLAC__int64 in[], const FLAC__real window[], FLAC__real out[], uint32_t data_len)
{
	uint32_t i;
	for(i = 0; i < data_len; i++)
		out[i] = in[i] * window[i];
}

void FLAC__lpc_window_data_partial(const FLAC__int32 in[], const FLAC__real window[], FLAC__real out[], uint32_t data_len, uint32_t part_size, uint32_t data_shift)
{
	uint32_t i, j;
	if((part_size + data_shift) < data_len){
		for(i = 0; i < part_size; i++)
			out[i] = in[data_shift+i] * window[i];
		i = flac_min(i,data_len - part_size - data_shift);
		for(j = data_len - part_size; j < data_len; i++, j++)
			out[i] = in[data_shift+i] * window[j];
		if(i < data_len)
			out[i] = 0.0f;
	}
}

void FLAC__lpc_window_data_partial_wide(const FLAC__int64 in[], const FLAC__real window[], FLAC__real out[], uint32_t data_len, uint32_t part_size, uint32_t data_shift)
{
	uint32_t i, j;
	if((part_size + data_shift) < data_len){
		for(i = 0; i < part_size; i++)
			out[i] = in[data_shift+i] * window[i];
		i = flac_min(i,data_len - part_size - data_shift);
		for(j = data_len - part_size; j < data_len; i++, j++)
			out[i] = in[data_shift+i] * window[j];
		if(i < data_len)
			out[i] = 0.0f;
	}
}

void FLAC__lpc_compute_autocorrelation(const FLAC__real data[], uint32_t data_len, uint32_t lag, double autoc[])
{
	/* a readable, but slower, version */
#if 0
	double d;
	uint32_t i;

	FLAC__ASSERT(lag > 0);
	FLAC__ASSERT(lag <= data_len);

	/*
	 * Technically we should subtract the mean first like so:
	 *   for(i = 0; i < data_len; i++)
	 *     data[i] -= mean;
	 * but it appears not to make enough of a difference to matter, and
	 * most signals are already closely centered around zero
	 */
	while(lag--) {
		for(i = lag, d = 0.0; i < data_len; i++)
			d += data[i] * (double)data[i - lag];
		autoc[lag] = d;
	}
#endif
	if (data_len < FLAC__MAX_LPC_ORDER || lag > 16) {
		/*
		 * this version tends to run faster because of better data locality
		 * ('data_len' is usually much larger than 'lag')
		 */
		double d;
		uint32_t sample, coeff;
		const uint32_t limit = data_len - lag;

		FLAC__ASSERT(lag > 0);
		FLAC__ASSERT(lag <= data_len);

		for(coeff = 0; coeff < lag; coeff++)
			autoc[coeff] = 0.0;
		for(sample = 0; sample <= limit; sample++) {
			d = data[sample];
			for(coeff = 0; coeff < lag; coeff++)
				autoc[coeff] += d * data[sample+coeff];
		}
		for(; sample < data_len; sample++) {
			d = data[sample];
			for(coeff = 0; coeff < data_len - sample; coeff++)
				autoc[coeff] += d * data[sample+coeff];
		}
	}
	else if(lag <= 8) {
		#undef MAX_LAG
		#define MAX_LAG 8
		#include "deduplication/lpc_compute_autocorrelation_intrin.c"
	}
	else if(lag <= 12) {
		#undef MAX_LAG
		#define MAX_LAG 12
		#include "deduplication/lpc_compute_autocorrelation_intrin.c"
	}
	else if(lag <= 16) {
		#undef MAX_LAG
		#define MAX_LAG 16
		#include "deduplication/lpc_compute_autocorrelation_intrin.c"
	}

}

#ifdef __wasm_simd128__
/* Discpress: the longest blocks the two functions below take on themselves; CHD's codecs write blocks of at most
 * 2,352 samples. (Their buffers are static because every WebAssembly instance has a single thread.) */
#define WASM_MAX_BLOCK 4096

/* Discpress: two lags to a vector, over the signal reversed and made double once. Each lag's products are added in
 * the order FLAC__lpc_compute_autocorrelation() adds them, so that the sums are the same to the last bit. */
void FLAC__lpc_compute_autocorrelation_intrin_wasm(const FLAC__real data[], uint32_t data_len, uint32_t lag, double autoc[])
{
	static double reversed[WASM_MAX_BLOCK + 14]; /* data[i] is reversed[data_len-1-i]; then zeros, for data[-14] to data[-1] */
	double sums[14];
	v128_t s0, s1, s2, s3, s4, s5, s6;
	uint32_t i;

	if(data_len < FLAC__MAX_LPC_ORDER || data_len > WASM_MAX_BLOCK || lag > 14) {
		FLAC__lpc_compute_autocorrelation(data, data_len, lag, autoc);
		return;
	}
	for(i = 0; i + 4 <= data_len; i += 4) {
		v128_t x = wasm_v128_load(&data[data_len - 4 - i]);
		x = wasm_i32x4_shuffle(x, x, 3, 2, 1, 0);
		wasm_v128_store(&reversed[i], wasm_f64x2_promote_low_f32x4(x));
		wasm_v128_store(&reversed[i + 2], wasm_f64x2_promote_low_f32x4(wasm_i64x2_shuffle(x, x, 1, 0)));
	}
	for(; i < data_len; i++)
		reversed[i] = data[data_len - 1 - i];
	memset(&reversed[data_len], 0, 14 * sizeof(double));

	s0 = s1 = s2 = s3 = s4 = s5 = s6 = wasm_f64x2_splat(0.0);
	for(i = data_len; i-- > 0; ) {
		const double *p = &reversed[i];
		v128_t const d = wasm_v128_load64_splat(p);
		s0 = wasm_f64x2_add(s0, wasm_f64x2_mul(d, wasm_v128_load(p)));
		s1 = wasm_f64x2_add(s1, wasm_f64x2_mul(d, wasm_v128_load(p + 2)));
		s2 = wasm_f64x2_add(s2, wasm_f64x2_mul(d, wasm_v128_load(p + 4)));
		s3 = wasm_f64x2_add(s3, wasm_f64x2_mul(d, wasm_v128_load(p + 6)));
		s4 = wasm_f64x2_add(s4, wasm_f64x2_mul(d, wasm_v128_load(p + 8)));
		s5 = wasm_f64x2_add(s5, wasm_f64x2_mul(d, wasm_v128_load(p + 10)));
		s6 = wasm_f64x2_add(s6, wasm_f64x2_mul(d, wasm_v128_load(p + 12)));
	}
	wasm_v128_store(&sums[0], s0);
	wasm_v128_store(&sums[2], s1);
	wasm_v128_store(&sums[4], s2);
	wasm_v128_store(&sums[6], s3);
	wasm_v128_store(&sums[8], s4);
	wasm_v128_store(&sums[10], s5);
	wasm_v128_store(&sums[12], s6);
	memcpy(autoc, sums, lag * sizeof(double));
}
#endif

void FLAC__lpc_compute_lp_coefficients(const double autoc[], uint32_t *max_order, FLAC__real lp_coeff[][FLAC__MAX_LPC_ORDER], double error[])
{
	uint32_t i, j;
	double r, err, lpc[FLAC__MAX_LPC_ORDER];

	FLAC__ASSERT(0 != max_order);
	FLAC__ASSERT(0 < *max_order);
	FLAC__ASSERT(*max_order <= FLAC__MAX_LPC_ORDER);
	FLAC__ASSERT(autoc[0] != 0.0);

	err = autoc[0];

	for(i = 0; i < *max_order; i++) {
		/* Sum up this iteration's reflection coefficient. */
		r = -autoc[i+1];
		for(j = 0; j < i; j++)
			r -= lpc[j] * autoc[i-j];
		r /= err;

		/* Update LPC coefficients and total error. */
		lpc[i]=r;
		for(j = 0; j < (i>>1); j++) {
			double tmp = lpc[j];
			lpc[j] += r * lpc[i-1-j];
			lpc[i-1-j] += r * tmp;
		}
		if(i & 1)
			lpc[j] += lpc[j] * r;

		err *= (1.0 - r * r);

		/* save this order */
		for(j = 0; j <= i; j++)
			lp_coeff[i][j] = (FLAC__real)(-lpc[j]); /* negate FIR filter coeff to get predictor coeff */
		error[i] = err;

		/* see SF bug https://sourceforge.net/p/flac/bugs/234/ */
		if(err == 0.0) {
			*max_order = i+1;
			return;
		}
	}
}

int FLAC__lpc_quantize_coefficients(const FLAC__real lp_coeff[], uint32_t order, uint32_t precision, FLAC__int32 qlp_coeff[], int *shift)
{
	uint32_t i;
	double cmax;
	FLAC__int32 qmax, qmin;

	FLAC__ASSERT(precision > 0);
	FLAC__ASSERT(precision >= FLAC__MIN_QLP_COEFF_PRECISION);

	/* drop one bit for the sign; from here on out we consider only |lp_coeff[i]| */
	precision--;
	qmax = 1 << precision;
	qmin = -qmax;
	qmax--;

	/* calc cmax = max( |lp_coeff[i]| ) */
	cmax = 0.0;
	for(i = 0; i < order; i++) {
		const double d = fabs(lp_coeff[i]);
		if(d > cmax)
			cmax = d;
	}

	if(cmax <= 0.0) {
		/* => coefficients are all 0, which means our constant-detect didn't work */
		return 2;
	}
	else {
		const int max_shiftlimit = (1 << (FLAC__SUBFRAME_LPC_QLP_SHIFT_LEN-1)) - 1;
		const int min_shiftlimit = -max_shiftlimit - 1;
		int log2cmax;

		(void)frexp(cmax, &log2cmax);
		log2cmax--;
		*shift = (int)precision - log2cmax - 1;

		if(*shift > max_shiftlimit)
			*shift = max_shiftlimit;
		else if(*shift < min_shiftlimit)
			return 1;
	}

	if(*shift >= 0) {
		double error = 0.0;
		FLAC__int32 q;
		for(i = 0; i < order; i++) {
			error += lp_coeff[i] * (1 << *shift);
			q = lround(error);

#ifdef FLAC__OVERFLOW_DETECT
			if(q > qmax+1) /* we expect q==qmax+1 occasionally due to rounding */
				fprintf(stderr,"FLAC__lpc_quantize_coefficients: quantizer overflow: q>qmax %d>%d shift=%d cmax=%f precision=%u lpc[%u]=%f\n",q,qmax,*shift,cmax,precision+1,i,lp_coeff[i]);
			else if(q < qmin)
				fprintf(stderr,"FLAC__lpc_quantize_coefficients: quantizer overflow: q<qmin %d<%d shift=%d cmax=%f precision=%u lpc[%u]=%f\n",q,qmin,*shift,cmax,precision+1,i,lp_coeff[i]);
#endif
			if(q > qmax)
				q = qmax;
			else if(q < qmin)
				q = qmin;
			error -= q;
			qlp_coeff[i] = q;
		}
	}
	/* negative shift is very rare but due to design flaw, negative shift is
	 * not allowed in the decoder, so it must be handled specially by scaling
	 * down coeffs
	 */
	else {
		const int nshift = -(*shift);
		double error = 0.0;
		FLAC__int32 q;
#ifndef NDEBUG
		fprintf(stderr,"FLAC__lpc_quantize_coefficients: negative shift=%d order=%u cmax=%f\n", *shift, order, cmax);
#endif
		for(i = 0; i < order; i++) {
			error += lp_coeff[i] / (1 << nshift);
			q = lround(error);
#ifdef FLAC__OVERFLOW_DETECT
			if(q > qmax+1) /* we expect q==qmax+1 occasionally due to rounding */
				fprintf(stderr,"FLAC__lpc_quantize_coefficients: quantizer overflow: q>qmax %d>%d shift=%d cmax=%f precision=%u lpc[%u]=%f\n",q,qmax,*shift,cmax,precision+1,i,lp_coeff[i]);
			else if(q < qmin)
				fprintf(stderr,"FLAC__lpc_quantize_coefficients: quantizer overflow: q<qmin %d<%d shift=%d cmax=%f precision=%u lpc[%u]=%f\n",q,qmin,*shift,cmax,precision+1,i,lp_coeff[i]);
#endif
			if(q > qmax)
				q = qmax;
			else if(q < qmin)
				q = qmin;
			error -= q;
			qlp_coeff[i] = q;
		}
		*shift = 0;
	}

	return 0;
}

#if defined(_MSC_VER)
// silence MSVC warnings about __restrict modifier
#pragma warning ( disable : 4028 )
#endif

#ifdef __wasm_simd128__
/* Discpress: for a signal and coefficients of up to 16 bits. Every sample is paired with the one before it, so that
 * one multiplication of pairs adds two coefficients' products for four samples. */
#define WASM_RESIDUAL(PAIRS) \
	for(; i + 4 <= (int)data_len; i += 4) { \
		v128_t sum = wasm_i32x4_dot_i16x8(taps[0], wasm_v128_load(&pair[i - 1])); \
		for(k = 1; k < PAIRS; k++) \
			sum = wasm_i32x4_add(sum, wasm_i32x4_dot_i16x8(taps[k], wasm_v128_load(&pair[i - 1 - 2 * k]))); \
		wasm_v128_store(&residual[i], wasm_i32x4_sub(wasm_v128_load(&data[i]), wasm_i32x4_shr(sum, (uint32_t)lp_quantization))); \
	}

void FLAC__lpc_compute_residual_from_qlp_coefficients_16_intrin_wasm(const FLAC__int32 * flac_restrict data, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict residual)
{
	static FLAC__int32 pairs[12 + WASM_MAX_BLOCK];
	FLAC__int32 * const pair = pairs + 12; /* pair[i] is data[i] in the low half and data[i-1] in the high half */
	int const first = -(int)order; /* the first sample there is */
	v128_t taps[6];
	int i, k;

	if(order > 12 || data_len > WASM_MAX_BLOCK || lp_quantization < 0 || lp_quantization > 31) {
		FLAC__lpc_compute_residual_from_qlp_coefficients(data, data_len, qlp_coeff, order, lp_quantization, residual);
		return;
	}
	/* (an odd order's last pair has a coefficient of 0 for the sample before the first) */
	pair[first] = (FLAC__int32)(FLAC__uint16)data[first];
	for(i = first + 1; i + 4 <= (int)data_len; i += 4)
		wasm_v128_store(&pair[i], wasm_i16x8_shuffle(wasm_v128_load(&data[i]), wasm_v128_load(&data[i - 1]), 0, 8, 2, 10, 4, 12, 6, 14));
	for(; i < (int)data_len; i++)
		pair[i] = (FLAC__int32)((FLAC__uint16)data[i] | ((FLAC__uint32)data[i - 1] << 16));
	for(k = 0; 2 * k < (int)order; k++) {
		FLAC__uint32 const second = 2 * k + 1 < (int)order ? (FLAC__uint32)qlp_coeff[2 * k + 1] : 0;
		taps[k] = wasm_i32x4_splat((FLAC__int32)((FLAC__uint16)qlp_coeff[2 * k] | (second << 16)));
	}

	i = 0;
	switch((order + 1) / 2) { /* (each its own loop, which the compiler unrolls) */
		case 1: WASM_RESIDUAL(1) break;
		case 2: WASM_RESIDUAL(2) break;
		case 3: WASM_RESIDUAL(3) break;
		case 4: WASM_RESIDUAL(4) break;
		case 5: WASM_RESIDUAL(5) break;
		case 6: WASM_RESIDUAL(6) break;
	}
	for(; i < (int)data_len; i++) {
		FLAC__int32 sum = 0;
		for(k = (int)order - 1; k >= 0; k--)
			sum += qlp_coeff[k] * data[i - k - 1];
		residual[i] = data[i] - (sum >> lp_quantization);
	}
}
#endif

void FLAC__lpc_compute_residual_from_qlp_coefficients(const FLAC__int32 * flac_restrict data, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict residual)
#if defined(FLAC__OVERFLOW_DETECT) || !defined(FLAC__LPC_UNROLLED_FILTER_LOOPS)
{
	FLAC__int64 sumo;
	uint32_t i, j;
	FLAC__int32 sum;
	const FLAC__int32 *history;

#ifdef FLAC__OVERFLOW_DETECT_VERBOSE
	fprintf(stderr,"FLAC__lpc_compute_residual_from_qlp_coefficients: data_len=%d, order=%u, lpq=%d",data_len,order,lp_quantization);
	for(i=0;i<order;i++)
		fprintf(stderr,", q[%u]=%d",i,qlp_coeff[i]);
	fprintf(stderr,"\n");
#endif
	FLAC__ASSERT(order > 0);

	for(i = 0; i < data_len; i++) {
		sumo = 0;
		sum = 0;
		history = data;
		for(j = 0; j < order; j++) {
			sum += qlp_coeff[j] * (*(--history));
			sumo += (FLAC__int64)qlp_coeff[j] * (FLAC__int64)(*history);
			if(sumo > 2147483647ll || sumo < -2147483648ll)
				fprintf(stderr,"FLAC__lpc_compute_residual_from_qlp_coefficients: OVERFLOW, i=%u, j=%u, c=%d, d=%d, sumo=%" PRId64 "\n",i,j,qlp_coeff[j],*history,sumo);
		}
		*(residual++) = *(data++) - (sum >> lp_quantization);
	}

	/* Here's a slower but clearer version:
	for(i = 0; i < data_len; i++) {
		sum = 0;
		for(j = 0; j < order; j++)
			sum += qlp_coeff[j] * data[i-j-1];
		residual[i] = data[i] - (sum >> lp_quantization);
	}
	*/
}
#else /* fully unrolled version for normal use */
{
	int i;
	FLAC__int32 sum;

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

#ifdef __wasm_simd128__
	/* Discpress: integer-only SIMD128 QLP residual (strictly associative, bit-exact) */
	if (lp_quantization >= 0 && lp_quantization < 32) {
		i = 0;
		for (; i + 4 <= (int)data_len; i += 4) {
			v128_t vsum = wasm_i32x4_splat(0);
			int j = (int)order - 1;
			for (; j >= 0; j--) {
				v128_t c = wasm_i32x4_splat(qlp_coeff[j]);
				v128_t d = wasm_v128_load(&data[i - j - 1]);
				vsum = wasm_i32x4_add(vsum, wasm_i32x4_mul(c, d));
			}
			v128_t cur = wasm_v128_load(&data[i]);
			wasm_v128_store(&residual[i], wasm_i32x4_sub(cur, wasm_i32x4_shr(vsum, (uint32_t)lp_quantization)));
		}
		for (; i < (int)data_len; i++) {
			sum = 0;
			for (int j = (int)order - 1; j >= 0; j--)
				sum += qlp_coeff[j] * data[i - j - 1];
			residual[i] = data[i] - (sum >> lp_quantization);
		}
		return;
	}
#endif

	/*
	 * We do unique versions up to 12th order since that's the subset limit.
	 * Also they are roughly ordered to match frequency of occurrence to
	 * minimize branching.
	 */
	if(order <= 12) {
		if(order > 8) {
			if(order > 10) {
				if(order == 12) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[11] * data[i-12];
						sum += qlp_coeff[10] * data[i-11];
						sum += qlp_coeff[9] * data[i-10];
						sum += qlp_coeff[8] * data[i-9];
						sum += qlp_coeff[7] * data[i-8];
						sum += qlp_coeff[6] * data[i-7];
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 11 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[10] * data[i-11];
						sum += qlp_coeff[9] * data[i-10];
						sum += qlp_coeff[8] * data[i-9];
						sum += qlp_coeff[7] * data[i-8];
						sum += qlp_coeff[6] * data[i-7];
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
			else {
				if(order == 10) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[9] * data[i-10];
						sum += qlp_coeff[8] * data[i-9];
						sum += qlp_coeff[7] * data[i-8];
						sum += qlp_coeff[6] * data[i-7];
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 9 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[8] * data[i-9];
						sum += qlp_coeff[7] * data[i-8];
						sum += qlp_coeff[6] * data[i-7];
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
		}
		else if(order > 4) {
			if(order > 6) {
				if(order == 8) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[7] * data[i-8];
						sum += qlp_coeff[6] * data[i-7];
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 7 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[6] * data[i-7];
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
			else {
				if(order == 6) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[5] * data[i-6];
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 5 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[4] * data[i-5];
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
		}
		else {
			if(order > 2) {
				if(order == 4) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[3] * data[i-4];
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 3 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[2] * data[i-3];
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
			else {
				if(order == 2) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[1] * data[i-2];
						sum += qlp_coeff[0] * data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 1 */
					for(i = 0; i < (int)data_len; i++)
						residual[i] = data[i] - ((qlp_coeff[0] * data[i-1]) >> lp_quantization);
				}
			}
		}
	}
	else { /* order > 12 */
		for(i = 0; i < (int)data_len; i++) {
			sum = 0;
			switch(order) {
				case 32: sum += qlp_coeff[31] * data[i-32]; /* Falls through. */
				case 31: sum += qlp_coeff[30] * data[i-31]; /* Falls through. */
				case 30: sum += qlp_coeff[29] * data[i-30]; /* Falls through. */
				case 29: sum += qlp_coeff[28] * data[i-29]; /* Falls through. */
				case 28: sum += qlp_coeff[27] * data[i-28]; /* Falls through. */
				case 27: sum += qlp_coeff[26] * data[i-27]; /* Falls through. */
				case 26: sum += qlp_coeff[25] * data[i-26]; /* Falls through. */
				case 25: sum += qlp_coeff[24] * data[i-25]; /* Falls through. */
				case 24: sum += qlp_coeff[23] * data[i-24]; /* Falls through. */
				case 23: sum += qlp_coeff[22] * data[i-23]; /* Falls through. */
				case 22: sum += qlp_coeff[21] * data[i-22]; /* Falls through. */
				case 21: sum += qlp_coeff[20] * data[i-21]; /* Falls through. */
				case 20: sum += qlp_coeff[19] * data[i-20]; /* Falls through. */
				case 19: sum += qlp_coeff[18] * data[i-19]; /* Falls through. */
				case 18: sum += qlp_coeff[17] * data[i-18]; /* Falls through. */
				case 17: sum += qlp_coeff[16] * data[i-17]; /* Falls through. */
				case 16: sum += qlp_coeff[15] * data[i-16]; /* Falls through. */
				case 15: sum += qlp_coeff[14] * data[i-15]; /* Falls through. */
				case 14: sum += qlp_coeff[13] * data[i-14]; /* Falls through. */
				case 13: sum += qlp_coeff[12] * data[i-13];
				         sum += qlp_coeff[11] * data[i-12];
				         sum += qlp_coeff[10] * data[i-11];
				         sum += qlp_coeff[ 9] * data[i-10];
				         sum += qlp_coeff[ 8] * data[i- 9];
				         sum += qlp_coeff[ 7] * data[i- 8];
				         sum += qlp_coeff[ 6] * data[i- 7];
				         sum += qlp_coeff[ 5] * data[i- 6];
				         sum += qlp_coeff[ 4] * data[i- 5];
				         sum += qlp_coeff[ 3] * data[i- 4];
				         sum += qlp_coeff[ 2] * data[i- 3];
				         sum += qlp_coeff[ 1] * data[i- 2];
				         sum += qlp_coeff[ 0] * data[i- 1];
			}
			residual[i] = data[i] - (sum >> lp_quantization);
		}
	}
}
#endif

void FLAC__lpc_compute_residual_from_qlp_coefficients_wide(const FLAC__int32 * flac_restrict data, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict residual)
#if defined(FLAC__OVERFLOW_DETECT) || !defined(FLAC__LPC_UNROLLED_FILTER_LOOPS)
{
	uint32_t i, j;
	FLAC__int64 sum;
	const FLAC__int32 *history;

#ifdef FLAC__OVERFLOW_DETECT_VERBOSE
	fprintf(stderr,"FLAC__lpc_compute_residual_from_qlp_coefficients_wide: data_len=%d, order=%u, lpq=%d",data_len,order,lp_quantization);
	for(i=0;i<order;i++)
		fprintf(stderr,", q[%u]=%d",i,qlp_coeff[i]);
	fprintf(stderr,"\n");
#endif
	FLAC__ASSERT(order > 0);

	for(i = 0; i < data_len; i++) {
		sum = 0;
		history = data;
		for(j = 0; j < order; j++)
			sum += (FLAC__int64)qlp_coeff[j] * (FLAC__int64)(*(--history));
		if(FLAC__bitmath_silog2((FLAC__int64)(*data) - (sum >> lp_quantization)) > 32) {
			fprintf(stderr,"FLAC__lpc_compute_residual_from_qlp_coefficients_wide: OVERFLOW, i=%u, data=%d, sum=%" PRId64 ", residual=%" PRId64 "\n", i, *data, (int64_t)(sum >> lp_quantization), ((FLAC__int64)(*data) - (sum >> lp_quantization)));
			break;
		}
		*(residual++) = *(data++) - (FLAC__int32)(sum >> lp_quantization);
	}
}
#else /* fully unrolled version for normal use */
{
	int i;
	FLAC__int64 sum;

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

	/*
	 * We do unique versions up to 12th order since that's the subset limit.
	 * Also they are roughly ordered to match frequency of occurrence to
	 * minimize branching.
	 */
	if(order <= 12) {
		if(order > 8) {
			if(order > 10) {
				if(order == 12) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[11] * (FLAC__int64)data[i-12];
						sum += qlp_coeff[10] * (FLAC__int64)data[i-11];
						sum += qlp_coeff[9] * (FLAC__int64)data[i-10];
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 11 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[10] * (FLAC__int64)data[i-11];
						sum += qlp_coeff[9] * (FLAC__int64)data[i-10];
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
			else {
				if(order == 10) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[9] * (FLAC__int64)data[i-10];
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 9 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
		}
		else if(order > 4) {
			if(order > 6) {
				if(order == 8) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 7 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
			else {
				if(order == 6) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 5 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
		}
		else {
			if(order > 2) {
				if(order == 4) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 3 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
			}
			else {
				if(order == 2) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						residual[i] = data[i] - (sum >> lp_quantization);
					}
				}
				else { /* order == 1 */
					for(i = 0; i < (int)data_len; i++)
						residual[i] = data[i] - ((qlp_coeff[0] * (FLAC__int64)data[i-1]) >> lp_quantization);
				}
			}
		}
	}
	else { /* order > 12 */
		for(i = 0; i < (int)data_len; i++) {
			sum = 0;
			switch(order) {
				case 32: sum += qlp_coeff[31] * (FLAC__int64)data[i-32]; /* Falls through. */
				case 31: sum += qlp_coeff[30] * (FLAC__int64)data[i-31]; /* Falls through. */
				case 30: sum += qlp_coeff[29] * (FLAC__int64)data[i-30]; /* Falls through. */
				case 29: sum += qlp_coeff[28] * (FLAC__int64)data[i-29]; /* Falls through. */
				case 28: sum += qlp_coeff[27] * (FLAC__int64)data[i-28]; /* Falls through. */
				case 27: sum += qlp_coeff[26] * (FLAC__int64)data[i-27]; /* Falls through. */
				case 26: sum += qlp_coeff[25] * (FLAC__int64)data[i-26]; /* Falls through. */
				case 25: sum += qlp_coeff[24] * (FLAC__int64)data[i-25]; /* Falls through. */
				case 24: sum += qlp_coeff[23] * (FLAC__int64)data[i-24]; /* Falls through. */
				case 23: sum += qlp_coeff[22] * (FLAC__int64)data[i-23]; /* Falls through. */
				case 22: sum += qlp_coeff[21] * (FLAC__int64)data[i-22]; /* Falls through. */
				case 21: sum += qlp_coeff[20] * (FLAC__int64)data[i-21]; /* Falls through. */
				case 20: sum += qlp_coeff[19] * (FLAC__int64)data[i-20]; /* Falls through. */
				case 19: sum += qlp_coeff[18] * (FLAC__int64)data[i-19]; /* Falls through. */
				case 18: sum += qlp_coeff[17] * (FLAC__int64)data[i-18]; /* Falls through. */
				case 17: sum += qlp_coeff[16] * (FLAC__int64)data[i-17]; /* Falls through. */
				case 16: sum += qlp_coeff[15] * (FLAC__int64)data[i-16]; /* Falls through. */
				case 15: sum += qlp_coeff[14] * (FLAC__int64)data[i-15]; /* Falls through. */
				case 14: sum += qlp_coeff[13] * (FLAC__int64)data[i-14]; /* Falls through. */
				case 13: sum += qlp_coeff[12] * (FLAC__int64)data[i-13];
				         sum += qlp_coeff[11] * (FLAC__int64)data[i-12];
				         sum += qlp_coeff[10] * (FLAC__int64)data[i-11];
				         sum += qlp_coeff[ 9] * (FLAC__int64)data[i-10];
				         sum += qlp_coeff[ 8] * (FLAC__int64)data[i- 9];
				         sum += qlp_coeff[ 7] * (FLAC__int64)data[i- 8];
				         sum += qlp_coeff[ 6] * (FLAC__int64)data[i- 7];
				         sum += qlp_coeff[ 5] * (FLAC__int64)data[i- 6];
				         sum += qlp_coeff[ 4] * (FLAC__int64)data[i- 5];
				         sum += qlp_coeff[ 3] * (FLAC__int64)data[i- 4];
				         sum += qlp_coeff[ 2] * (FLAC__int64)data[i- 3];
				         sum += qlp_coeff[ 1] * (FLAC__int64)data[i- 2];
				         sum += qlp_coeff[ 0] * (FLAC__int64)data[i- 1];
			}
			residual[i] = data[i] - (sum >> lp_quantization);
		}
	}
}
#endif

FLAC__bool FLAC__lpc_compute_residual_from_qlp_coefficients_limit_residual(const FLAC__int32 * flac_restrict data, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict residual)
{
	int i;
	FLAC__int64 sum, residual_to_check;

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

	for(i = 0; i < (int)data_len; i++) {
		sum = 0;
		switch(order) {
			case 32: sum += qlp_coeff[31] * (FLAC__int64)data[i-32]; /* Falls through. */
			case 31: sum += qlp_coeff[30] * (FLAC__int64)data[i-31]; /* Falls through. */
			case 30: sum += qlp_coeff[29] * (FLAC__int64)data[i-30]; /* Falls through. */
			case 29: sum += qlp_coeff[28] * (FLAC__int64)data[i-29]; /* Falls through. */
			case 28: sum += qlp_coeff[27] * (FLAC__int64)data[i-28]; /* Falls through. */
			case 27: sum += qlp_coeff[26] * (FLAC__int64)data[i-27]; /* Falls through. */
			case 26: sum += qlp_coeff[25] * (FLAC__int64)data[i-26]; /* Falls through. */
			case 25: sum += qlp_coeff[24] * (FLAC__int64)data[i-25]; /* Falls through. */
			case 24: sum += qlp_coeff[23] * (FLAC__int64)data[i-24]; /* Falls through. */
			case 23: sum += qlp_coeff[22] * (FLAC__int64)data[i-23]; /* Falls through. */
			case 22: sum += qlp_coeff[21] * (FLAC__int64)data[i-22]; /* Falls through. */
			case 21: sum += qlp_coeff[20] * (FLAC__int64)data[i-21]; /* Falls through. */
			case 20: sum += qlp_coeff[19] * (FLAC__int64)data[i-20]; /* Falls through. */
			case 19: sum += qlp_coeff[18] * (FLAC__int64)data[i-19]; /* Falls through. */
			case 18: sum += qlp_coeff[17] * (FLAC__int64)data[i-18]; /* Falls through. */
			case 17: sum += qlp_coeff[16] * (FLAC__int64)data[i-17]; /* Falls through. */
			case 16: sum += qlp_coeff[15] * (FLAC__int64)data[i-16]; /* Falls through. */
			case 15: sum += qlp_coeff[14] * (FLAC__int64)data[i-15]; /* Falls through. */
			case 14: sum += qlp_coeff[13] * (FLAC__int64)data[i-14]; /* Falls through. */
			case 13: sum += qlp_coeff[12] * (FLAC__int64)data[i-13]; /* Falls through. */
			case 12: sum += qlp_coeff[11] * (FLAC__int64)data[i-12]; /* Falls through. */
			case 11: sum += qlp_coeff[10] * (FLAC__int64)data[i-11]; /* Falls through. */
			case 10: sum += qlp_coeff[ 9] * (FLAC__int64)data[i-10]; /* Falls through. */
			case  9: sum += qlp_coeff[ 8] * (FLAC__int64)data[i- 9]; /* Falls through. */
			case  8: sum += qlp_coeff[ 7] * (FLAC__int64)data[i- 8]; /* Falls through. */
			case  7: sum += qlp_coeff[ 6] * (FLAC__int64)data[i- 7]; /* Falls through. */
			case  6: sum += qlp_coeff[ 5] * (FLAC__int64)data[i- 6]; /* Falls through. */
			case  5: sum += qlp_coeff[ 4] * (FLAC__int64)data[i- 5]; /* Falls through. */
			case  4: sum += qlp_coeff[ 3] * (FLAC__int64)data[i- 4]; /* Falls through. */
			case  3: sum += qlp_coeff[ 2] * (FLAC__int64)data[i- 3]; /* Falls through. */
			case  2: sum += qlp_coeff[ 1] * (FLAC__int64)data[i- 2]; /* Falls through. */
			case  1: sum += qlp_coeff[ 0] * (FLAC__int64)data[i- 1];
		}
		residual_to_check = data[i] - (sum >> lp_quantization);
		 /* residual must not be INT32_MIN because abs(INT32_MIN) is undefined */
		if(residual_to_check <= INT32_MIN || residual_to_check > INT32_MAX)
			return false;
		else
			residual[i] = residual_to_check;
	}
	return true;
}

FLAC__bool FLAC__lpc_compute_residual_from_qlp_coefficients_limit_residual_33bit(const FLAC__int64 * flac_restrict data, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict residual)
{
	int i;
	FLAC__int64 sum, residual_to_check;

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

	for(i = 0; i < (int)data_len; i++) {
		sum = 0;
		switch(order) {
			case 32: sum += qlp_coeff[31] * data[i-32]; /* Falls through. */
			case 31: sum += qlp_coeff[30] * data[i-31]; /* Falls through. */
			case 30: sum += qlp_coeff[29] * data[i-30]; /* Falls through. */
			case 29: sum += qlp_coeff[28] * data[i-29]; /* Falls through. */
			case 28: sum += qlp_coeff[27] * data[i-28]; /* Falls through. */
			case 27: sum += qlp_coeff[26] * data[i-27]; /* Falls through. */
			case 26: sum += qlp_coeff[25] * data[i-26]; /* Falls through. */
			case 25: sum += qlp_coeff[24] * data[i-25]; /* Falls through. */
			case 24: sum += qlp_coeff[23] * data[i-24]; /* Falls through. */
			case 23: sum += qlp_coeff[22] * data[i-23]; /* Falls through. */
			case 22: sum += qlp_coeff[21] * data[i-22]; /* Falls through. */
			case 21: sum += qlp_coeff[20] * data[i-21]; /* Falls through. */
			case 20: sum += qlp_coeff[19] * data[i-20]; /* Falls through. */
			case 19: sum += qlp_coeff[18] * data[i-19]; /* Falls through. */
			case 18: sum += qlp_coeff[17] * data[i-18]; /* Falls through. */
			case 17: sum += qlp_coeff[16] * data[i-17]; /* Falls through. */
			case 16: sum += qlp_coeff[15] * data[i-16]; /* Falls through. */
			case 15: sum += qlp_coeff[14] * data[i-15]; /* Falls through. */
			case 14: sum += qlp_coeff[13] * data[i-14]; /* Falls through. */
			case 13: sum += qlp_coeff[12] * data[i-13]; /* Falls through. */
			case 12: sum += qlp_coeff[11] * data[i-12]; /* Falls through. */
			case 11: sum += qlp_coeff[10] * data[i-11]; /* Falls through. */
			case 10: sum += qlp_coeff[ 9] * data[i-10]; /* Falls through. */
			case  9: sum += qlp_coeff[ 8] * data[i- 9]; /* Falls through. */
			case  8: sum += qlp_coeff[ 7] * data[i- 8]; /* Falls through. */
			case  7: sum += qlp_coeff[ 6] * data[i- 7]; /* Falls through. */
			case  6: sum += qlp_coeff[ 5] * data[i- 6]; /* Falls through. */
			case  5: sum += qlp_coeff[ 4] * data[i- 5]; /* Falls through. */
			case  4: sum += qlp_coeff[ 3] * data[i- 4]; /* Falls through. */
			case  3: sum += qlp_coeff[ 2] * data[i- 3]; /* Falls through. */
			case  2: sum += qlp_coeff[ 1] * data[i- 2]; /* Falls through. */
			case  1: sum += qlp_coeff[ 0] * data[i- 1];
		}
		residual_to_check = data[i] - (sum >> lp_quantization);
		/* residual must not be INT32_MIN because abs(INT32_MIN) is undefined */
		if(residual_to_check <= INT32_MIN || residual_to_check > INT32_MAX)
			return false;
		else
			residual[i] = residual_to_check;
	}
	return true;
}

#endif /* !defined FLAC__INTEGER_ONLY_LIBRARY */

uint32_t FLAC__lpc_max_prediction_before_shift_bps(uint32_t subframe_bps, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order)
{
	/* This used to be subframe_bps + qlp_coeff_precision + FLAC__bitmath_ilog2(order)
	 * but that treats both the samples as well as the predictor as unknown. The
	 * predictor is known however, so taking the log2 of the sum of the absolute values
	 * of all coefficients is a more accurate representation of the predictor */
	FLAC__int32 abs_sum_of_qlp_coeff = 0;
	uint32_t i;
	for(i = 0; i < order; i++)
		abs_sum_of_qlp_coeff += abs(qlp_coeff[i]);
	if(abs_sum_of_qlp_coeff == 0)
		abs_sum_of_qlp_coeff = 1;
	return subframe_bps + FLAC__bitmath_silog2(abs_sum_of_qlp_coeff);
}


uint32_t FLAC__lpc_max_residual_bps(uint32_t subframe_bps, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization)
{
	FLAC__int32 predictor_sum_bps = FLAC__lpc_max_prediction_before_shift_bps(subframe_bps, qlp_coeff, order) - lp_quantization;
	if((int)subframe_bps > predictor_sum_bps)
		return subframe_bps + 1;
	else
		return predictor_sum_bps + 1;
}

#if defined(FUZZING_BUILD_MODE_UNSAFE_FOR_PRODUCTION) && !defined(FUZZING_BUILD_MODE_FLAC_SANITIZE_SIGNED_INTEGER_OVERFLOW)
/* The attribute below is to silence the undefined sanitizer of oss-fuzz.
 * Because fuzzing feeds bogus predictors and residual samples to the
 * decoder, having overflows in this section is unavoidable. Also,
 * because the calculated values are audio path only, there is no
 * potential for security problems */
__attribute__((no_sanitize("signed-integer-overflow")))
#endif
void FLAC__lpc_restore_signal(const FLAC__int32 * flac_restrict residual, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict data)
#if defined(FLAC__OVERFLOW_DETECT) || !defined(FLAC__LPC_UNROLLED_FILTER_LOOPS)
{
	FLAC__int64 sumo;
	uint32_t i, j;
	FLAC__uint32 sum; /* Discpress: unsigned, so damaged data wraps as two's complement instead of overflowing (undefined) */
	const FLAC__int32 *r = residual, *history;

#ifdef FLAC__OVERFLOW_DETECT_VERBOSE
	fprintf(stderr,"FLAC__lpc_restore_signal: data_len=%d, order=%u, lpq=%d",data_len,order,lp_quantization);
	for(i=0;i<order;i++)
		fprintf(stderr,", q[%u]=%d",i,qlp_coeff[i]);
	fprintf(stderr,"\n");
#endif
	FLAC__ASSERT(order > 0);

	for(i = 0; i < data_len; i++) {
		sumo = 0;
		sum = 0;
		history = data;
		for(j = 0; j < order; j++) {
			sum += (FLAC__uint32)qlp_coeff[j] * (FLAC__uint32)(*(--history));
			sumo += (FLAC__int64)qlp_coeff[j] * (FLAC__int64)(*history);
#ifdef FLAC__OVERFLOW_DETECT
			if(sumo > 2147483647ll || sumo < -2147483648ll)
				fprintf(stderr,"FLAC__lpc_restore_signal: OVERFLOW, i=%u, j=%u, c=%d, d=%d, sumo=%" PRId64 "\n",i,j,qlp_coeff[j],*history,sumo);
#endif
		}
		*(data++) = (FLAC__int32)((FLAC__uint32)*(r++) + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
	}

	/* Here's a slower but clearer version:
	for(i = 0; i < data_len; i++) {
		sum = 0;
		for(j = 0; j < order; j++)
			sum += qlp_coeff[j] * data[i-j-1];
		data[i] = residual[i] + (sum >> lp_quantization);
	}
	*/
}
#else /* fully unrolled version for normal use */
{
	int i;
	FLAC__uint32 sum; /* Discpress: unsigned, so damaged data wraps as two's complement instead of overflowing (undefined) */

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

	/*
	 * We do unique versions up to 12th order since that's the subset limit.
	 * Also they are roughly ordered to match frequency of occurrence to
	 * minimize branching.
	 */
	if(order <= 12) {
		if(order > 8) {
			if(order > 10) {
				if(order == 12) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[11] * (FLAC__uint32)data[i-12];
						sum += (FLAC__uint32)qlp_coeff[10] * (FLAC__uint32)data[i-11];
						sum += (FLAC__uint32)qlp_coeff[9] * (FLAC__uint32)data[i-10];
						sum += (FLAC__uint32)qlp_coeff[8] * (FLAC__uint32)data[i-9];
						sum += (FLAC__uint32)qlp_coeff[7] * (FLAC__uint32)data[i-8];
						sum += (FLAC__uint32)qlp_coeff[6] * (FLAC__uint32)data[i-7];
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
				else { /* order == 11 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[10] * (FLAC__uint32)data[i-11];
						sum += (FLAC__uint32)qlp_coeff[9] * (FLAC__uint32)data[i-10];
						sum += (FLAC__uint32)qlp_coeff[8] * (FLAC__uint32)data[i-9];
						sum += (FLAC__uint32)qlp_coeff[7] * (FLAC__uint32)data[i-8];
						sum += (FLAC__uint32)qlp_coeff[6] * (FLAC__uint32)data[i-7];
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
			}
			else {
				if(order == 10) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[9] * (FLAC__uint32)data[i-10];
						sum += (FLAC__uint32)qlp_coeff[8] * (FLAC__uint32)data[i-9];
						sum += (FLAC__uint32)qlp_coeff[7] * (FLAC__uint32)data[i-8];
						sum += (FLAC__uint32)qlp_coeff[6] * (FLAC__uint32)data[i-7];
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
				else { /* order == 9 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[8] * (FLAC__uint32)data[i-9];
						sum += (FLAC__uint32)qlp_coeff[7] * (FLAC__uint32)data[i-8];
						sum += (FLAC__uint32)qlp_coeff[6] * (FLAC__uint32)data[i-7];
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
			}
		}
		else if(order > 4) {
			if(order > 6) {
				if(order == 8) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[7] * (FLAC__uint32)data[i-8];
						sum += (FLAC__uint32)qlp_coeff[6] * (FLAC__uint32)data[i-7];
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
				else { /* order == 7 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[6] * (FLAC__uint32)data[i-7];
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
			}
			else {
				if(order == 6) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[5] * (FLAC__uint32)data[i-6];
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
				else { /* order == 5 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[4] * (FLAC__uint32)data[i-5];
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
			}
		}
		else {
			if(order > 2) {
				if(order == 4) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[3] * (FLAC__uint32)data[i-4];
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
				else { /* order == 3 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[2] * (FLAC__uint32)data[i-3];
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
			}
			else {
				if(order == 2) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += (FLAC__uint32)qlp_coeff[1] * (FLAC__uint32)data[i-2];
						sum += (FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1];
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
					}
				}
				else { /* order == 1 */
					for(i = 0; i < (int)data_len; i++)
						data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)((FLAC__uint32)qlp_coeff[0] * (FLAC__uint32)data[i-1]) >> lp_quantization));
				}
			}
		}
	}
	else { /* order > 12 */
		for(i = 0; i < (int)data_len; i++) {
			sum = 0;
			switch(order) {
				case 32: sum += (FLAC__uint32)qlp_coeff[31] * (FLAC__uint32)data[i-32]; /* Falls through. */
				case 31: sum += (FLAC__uint32)qlp_coeff[30] * (FLAC__uint32)data[i-31]; /* Falls through. */
				case 30: sum += (FLAC__uint32)qlp_coeff[29] * (FLAC__uint32)data[i-30]; /* Falls through. */
				case 29: sum += (FLAC__uint32)qlp_coeff[28] * (FLAC__uint32)data[i-29]; /* Falls through. */
				case 28: sum += (FLAC__uint32)qlp_coeff[27] * (FLAC__uint32)data[i-28]; /* Falls through. */
				case 27: sum += (FLAC__uint32)qlp_coeff[26] * (FLAC__uint32)data[i-27]; /* Falls through. */
				case 26: sum += (FLAC__uint32)qlp_coeff[25] * (FLAC__uint32)data[i-26]; /* Falls through. */
				case 25: sum += (FLAC__uint32)qlp_coeff[24] * (FLAC__uint32)data[i-25]; /* Falls through. */
				case 24: sum += (FLAC__uint32)qlp_coeff[23] * (FLAC__uint32)data[i-24]; /* Falls through. */
				case 23: sum += (FLAC__uint32)qlp_coeff[22] * (FLAC__uint32)data[i-23]; /* Falls through. */
				case 22: sum += (FLAC__uint32)qlp_coeff[21] * (FLAC__uint32)data[i-22]; /* Falls through. */
				case 21: sum += (FLAC__uint32)qlp_coeff[20] * (FLAC__uint32)data[i-21]; /* Falls through. */
				case 20: sum += (FLAC__uint32)qlp_coeff[19] * (FLAC__uint32)data[i-20]; /* Falls through. */
				case 19: sum += (FLAC__uint32)qlp_coeff[18] * (FLAC__uint32)data[i-19]; /* Falls through. */
				case 18: sum += (FLAC__uint32)qlp_coeff[17] * (FLAC__uint32)data[i-18]; /* Falls through. */
				case 17: sum += (FLAC__uint32)qlp_coeff[16] * (FLAC__uint32)data[i-17]; /* Falls through. */
				case 16: sum += (FLAC__uint32)qlp_coeff[15] * (FLAC__uint32)data[i-16]; /* Falls through. */
				case 15: sum += (FLAC__uint32)qlp_coeff[14] * (FLAC__uint32)data[i-15]; /* Falls through. */
				case 14: sum += (FLAC__uint32)qlp_coeff[13] * (FLAC__uint32)data[i-14]; /* Falls through. */
				case 13: sum += (FLAC__uint32)qlp_coeff[12] * (FLAC__uint32)data[i-13];
				         sum += (FLAC__uint32)qlp_coeff[11] * (FLAC__uint32)data[i-12];
				         sum += (FLAC__uint32)qlp_coeff[10] * (FLAC__uint32)data[i-11];
				         sum += (FLAC__uint32)qlp_coeff[ 9] * (FLAC__uint32)data[i-10];
				         sum += (FLAC__uint32)qlp_coeff[ 8] * (FLAC__uint32)data[i- 9];
				         sum += (FLAC__uint32)qlp_coeff[ 7] * (FLAC__uint32)data[i- 8];
				         sum += (FLAC__uint32)qlp_coeff[ 6] * (FLAC__uint32)data[i- 7];
				         sum += (FLAC__uint32)qlp_coeff[ 5] * (FLAC__uint32)data[i- 6];
				         sum += (FLAC__uint32)qlp_coeff[ 4] * (FLAC__uint32)data[i- 5];
				         sum += (FLAC__uint32)qlp_coeff[ 3] * (FLAC__uint32)data[i- 4];
				         sum += (FLAC__uint32)qlp_coeff[ 2] * (FLAC__uint32)data[i- 3];
				         sum += (FLAC__uint32)qlp_coeff[ 1] * (FLAC__uint32)data[i- 2];
				         sum += (FLAC__uint32)qlp_coeff[ 0] * (FLAC__uint32)data[i- 1];
			}
			data[i] = (FLAC__int32)((FLAC__uint32)residual[i] + (FLAC__uint32)((FLAC__int32)sum >> lp_quantization));
		}
	}
}
#endif

void FLAC__lpc_restore_signal_wide(const FLAC__int32 * flac_restrict residual, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int32 * flac_restrict data)
#if defined(FLAC__OVERFLOW_DETECT) || !defined(FLAC__LPC_UNROLLED_FILTER_LOOPS)
{
	uint32_t i, j;
	FLAC__int64 sum;
	const FLAC__int32 *r = residual, *history;

#ifdef FLAC__OVERFLOW_DETECT_VERBOSE
	fprintf(stderr,"FLAC__lpc_restore_signal_wide: data_len=%d, order=%u, lpq=%d",data_len,order,lp_quantization);
	for(i=0;i<order;i++)
		fprintf(stderr,", q[%u]=%d",i,qlp_coeff[i]);
	fprintf(stderr,"\n");
#endif
	FLAC__ASSERT(order > 0);

	for(i = 0; i < data_len; i++) {
		sum = 0;
		history = data;
		for(j = 0; j < order; j++)
			sum += (FLAC__int64)qlp_coeff[j] * (FLAC__int64)(*(--history));
#ifdef FLAC__OVERFLOW_DETECT
		if(FLAC__bitmath_silog2((FLAC__int64)(*r) + (sum >> lp_quantization)) > 32) {
			fprintf(stderr,"FLAC__lpc_restore_signal_wide: OVERFLOW, i=%u, residual=%d, sum=%" PRId64 ", data=%" PRId64 "\n", i, *r, (sum >> lp_quantization), ((FLAC__int64)(*r) + (sum >> lp_quantization)));
			break;
		}
#endif
		*(data++) = (FLAC__int32)(*(r++) + (sum >> lp_quantization));
	}
}
#else /* fully unrolled version for normal use */
{
	int i;
	FLAC__int64 sum;

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

	/*
	 * We do unique versions up to 12th order since that's the subset limit.
	 * Also they are roughly ordered to match frequency of occurrence to
	 * minimize branching.
	 */
	if(order <= 12) {
		if(order > 8) {
			if(order > 10) {
				if(order == 12) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[11] * (FLAC__int64)data[i-12];
						sum += qlp_coeff[10] * (FLAC__int64)data[i-11];
						sum += qlp_coeff[9] * (FLAC__int64)data[i-10];
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
				else { /* order == 11 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[10] * (FLAC__int64)data[i-11];
						sum += qlp_coeff[9] * (FLAC__int64)data[i-10];
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
			}
			else {
				if(order == 10) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[9] * (FLAC__int64)data[i-10];
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
				else { /* order == 9 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[8] * (FLAC__int64)data[i-9];
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
			}
		}
		else if(order > 4) {
			if(order > 6) {
				if(order == 8) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[7] * (FLAC__int64)data[i-8];
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
				else { /* order == 7 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[6] * (FLAC__int64)data[i-7];
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
			}
			else {
				if(order == 6) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[5] * (FLAC__int64)data[i-6];
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
				else { /* order == 5 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[4] * (FLAC__int64)data[i-5];
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
			}
		}
		else {
			if(order > 2) {
				if(order == 4) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[3] * (FLAC__int64)data[i-4];
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
				else { /* order == 3 */
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[2] * (FLAC__int64)data[i-3];
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
			}
			else {
				if(order == 2) {
					for(i = 0; i < (int)data_len; i++) {
						sum = 0;
						sum += qlp_coeff[1] * (FLAC__int64)data[i-2];
						sum += qlp_coeff[0] * (FLAC__int64)data[i-1];
						data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
					}
				}
				else { /* order == 1 */
					for(i = 0; i < (int)data_len; i++)
						data[i] = (FLAC__int32)(residual[i] + ((qlp_coeff[0] * (FLAC__int64)data[i-1]) >> lp_quantization));
				}
			}
		}
	}
	else { /* order > 12 */
		for(i = 0; i < (int)data_len; i++) {
			sum = 0;
			switch(order) {
				case 32: sum += qlp_coeff[31] * (FLAC__int64)data[i-32]; /* Falls through. */
				case 31: sum += qlp_coeff[30] * (FLAC__int64)data[i-31]; /* Falls through. */
				case 30: sum += qlp_coeff[29] * (FLAC__int64)data[i-30]; /* Falls through. */
				case 29: sum += qlp_coeff[28] * (FLAC__int64)data[i-29]; /* Falls through. */
				case 28: sum += qlp_coeff[27] * (FLAC__int64)data[i-28]; /* Falls through. */
				case 27: sum += qlp_coeff[26] * (FLAC__int64)data[i-27]; /* Falls through. */
				case 26: sum += qlp_coeff[25] * (FLAC__int64)data[i-26]; /* Falls through. */
				case 25: sum += qlp_coeff[24] * (FLAC__int64)data[i-25]; /* Falls through. */
				case 24: sum += qlp_coeff[23] * (FLAC__int64)data[i-24]; /* Falls through. */
				case 23: sum += qlp_coeff[22] * (FLAC__int64)data[i-23]; /* Falls through. */
				case 22: sum += qlp_coeff[21] * (FLAC__int64)data[i-22]; /* Falls through. */
				case 21: sum += qlp_coeff[20] * (FLAC__int64)data[i-21]; /* Falls through. */
				case 20: sum += qlp_coeff[19] * (FLAC__int64)data[i-20]; /* Falls through. */
				case 19: sum += qlp_coeff[18] * (FLAC__int64)data[i-19]; /* Falls through. */
				case 18: sum += qlp_coeff[17] * (FLAC__int64)data[i-18]; /* Falls through. */
				case 17: sum += qlp_coeff[16] * (FLAC__int64)data[i-17]; /* Falls through. */
				case 16: sum += qlp_coeff[15] * (FLAC__int64)data[i-16]; /* Falls through. */
				case 15: sum += qlp_coeff[14] * (FLAC__int64)data[i-15]; /* Falls through. */
				case 14: sum += qlp_coeff[13] * (FLAC__int64)data[i-14]; /* Falls through. */
				case 13: sum += qlp_coeff[12] * (FLAC__int64)data[i-13];
				         sum += qlp_coeff[11] * (FLAC__int64)data[i-12];
				         sum += qlp_coeff[10] * (FLAC__int64)data[i-11];
				         sum += qlp_coeff[ 9] * (FLAC__int64)data[i-10];
				         sum += qlp_coeff[ 8] * (FLAC__int64)data[i- 9];
				         sum += qlp_coeff[ 7] * (FLAC__int64)data[i- 8];
				         sum += qlp_coeff[ 6] * (FLAC__int64)data[i- 7];
				         sum += qlp_coeff[ 5] * (FLAC__int64)data[i- 6];
				         sum += qlp_coeff[ 4] * (FLAC__int64)data[i- 5];
				         sum += qlp_coeff[ 3] * (FLAC__int64)data[i- 4];
				         sum += qlp_coeff[ 2] * (FLAC__int64)data[i- 3];
				         sum += qlp_coeff[ 1] * (FLAC__int64)data[i- 2];
				         sum += qlp_coeff[ 0] * (FLAC__int64)data[i- 1];
			}
			data[i] = (FLAC__int32) (residual[i] + (sum >> lp_quantization));
		}
	}
}
#endif

#if defined(FUZZING_BUILD_MODE_UNSAFE_FOR_PRODUCTION) && !defined(FUZZING_BUILD_MODE_FLAC_SANITIZE_SIGNED_INTEGER_OVERFLOW)
/* The attribute below is to silence the undefined sanitizer of oss-fuzz.
 * Because fuzzing feeds bogus predictors and residual samples to the
 * decoder, having overflows in this section is unavoidable. Also,
 * because the calculated values are audio path only, there is no
 * potential for security problems */
__attribute__((no_sanitize("signed-integer-overflow")))
#endif
void FLAC__lpc_restore_signal_wide_33bit(const FLAC__int32 * flac_restrict residual, uint32_t data_len, const FLAC__int32 * flac_restrict qlp_coeff, uint32_t order, int lp_quantization, FLAC__int64 * flac_restrict data)
#if defined(FLAC__OVERFLOW_DETECT) || !defined(FLAC__LPC_UNROLLED_FILTER_LOOPS)
{
	uint32_t i, j;
	FLAC__int64 sum;
	const FLAC__int32 *r = residual;
	const FLAC__int64 *history;

	FLAC__ASSERT(order > 0);

	for(i = 0; i < data_len; i++) {
		sum = 0;
		history = data;
		for(j = 0; j < order; j++)
			sum += (FLAC__int64)qlp_coeff[j] * (FLAC__int64)(*(--history));
#ifdef FLAC__OVERFLOW_DETECT
		if(FLAC__bitmath_silog2((FLAC__int64)(*r) + (sum >> lp_quantization)) > 33) {
			fprintf(stderr,"FLAC__lpc_restore_signal_33bit: OVERFLOW, i=%u, residual=%d, sum=%" PRId64 ", data=%" PRId64 "\n", i, *r, (sum >> lp_quantization), ((FLAC__int64)(*r) + (sum >> lp_quantization)));
			break;
		}
#endif
		*(data++) = (FLAC__int64)(*(r++)) + (sum >> lp_quantization);
	}
}
#else /* unrolled version for normal use */
{
	int i;
	FLAC__int64 sum;

	FLAC__ASSERT(order > 0);
	FLAC__ASSERT(order <= 32);

	for(i = 0; i < (int)data_len; i++) {
		sum = 0;
		switch(order) {
			case 32: sum += qlp_coeff[31] * data[i-32]; /* Falls through. */
			case 31: sum += qlp_coeff[30] * data[i-31]; /* Falls through. */
			case 30: sum += qlp_coeff[29] * data[i-30]; /* Falls through. */
			case 29: sum += qlp_coeff[28] * data[i-29]; /* Falls through. */
			case 28: sum += qlp_coeff[27] * data[i-28]; /* Falls through. */
			case 27: sum += qlp_coeff[26] * data[i-27]; /* Falls through. */
			case 26: sum += qlp_coeff[25] * data[i-26]; /* Falls through. */
			case 25: sum += qlp_coeff[24] * data[i-25]; /* Falls through. */
			case 24: sum += qlp_coeff[23] * data[i-24]; /* Falls through. */
			case 23: sum += qlp_coeff[22] * data[i-23]; /* Falls through. */
			case 22: sum += qlp_coeff[21] * data[i-22]; /* Falls through. */
			case 21: sum += qlp_coeff[20] * data[i-21]; /* Falls through. */
			case 20: sum += qlp_coeff[19] * data[i-20]; /* Falls through. */
			case 19: sum += qlp_coeff[18] * data[i-19]; /* Falls through. */
			case 18: sum += qlp_coeff[17] * data[i-18]; /* Falls through. */
			case 17: sum += qlp_coeff[16] * data[i-17]; /* Falls through. */
			case 16: sum += qlp_coeff[15] * data[i-16]; /* Falls through. */
			case 15: sum += qlp_coeff[14] * data[i-15]; /* Falls through. */
			case 14: sum += qlp_coeff[13] * data[i-14]; /* Falls through. */
			case 13: sum += qlp_coeff[12] * data[i-13]; /* Falls through. */
			case 12: sum += qlp_coeff[11] * data[i-12]; /* Falls through. */
			case 11: sum += qlp_coeff[10] * data[i-11]; /* Falls through. */
			case 10: sum += qlp_coeff[ 9] * data[i-10]; /* Falls through. */
			case  9: sum += qlp_coeff[ 8] * data[i- 9]; /* Falls through. */
			case  8: sum += qlp_coeff[ 7] * data[i- 8]; /* Falls through. */
			case  7: sum += qlp_coeff[ 6] * data[i- 7]; /* Falls through. */
			case  6: sum += qlp_coeff[ 5] * data[i- 6]; /* Falls through. */
			case  5: sum += qlp_coeff[ 4] * data[i- 5]; /* Falls through. */
			case  4: sum += qlp_coeff[ 3] * data[i- 4]; /* Falls through. */
			case  3: sum += qlp_coeff[ 2] * data[i- 3]; /* Falls through. */
			case  2: sum += qlp_coeff[ 1] * data[i- 2]; /* Falls through. */
			case  1: sum += qlp_coeff[ 0] * data[i- 1];
		}
		data[i] = residual[i] + (sum >> lp_quantization);
	}
}
#endif

#if defined(_MSC_VER)
#pragma warning ( default : 4028 )
#endif

#ifndef FLAC__INTEGER_ONLY_LIBRARY

double FLAC__lpc_compute_expected_bits_per_residual_sample(double lpc_error, uint32_t total_samples)
{
	double error_scale;

	FLAC__ASSERT(total_samples > 0);

	error_scale = 0.5 / (double)total_samples;

	return FLAC__lpc_compute_expected_bits_per_residual_sample_with_error_scale(lpc_error, error_scale);
}

double FLAC__lpc_compute_expected_bits_per_residual_sample_with_error_scale(double lpc_error, double error_scale)
{
	if(lpc_error > 0.0) {
		double bps = (double)0.5 * discpress_log(error_scale * lpc_error) / M_LN2;
		if(bps >= 0.0)
			return bps;
		else
			return 0.0;
	}
	else if(lpc_error < 0.0) { /* error should not be negative but can happen due to inadequate floating-point resolution */
		return 1e32;
	}
	else {
		return 0.0;
	}
}

uint32_t FLAC__lpc_compute_best_order(const double lpc_error[], uint32_t max_order, uint32_t total_samples, uint32_t overhead_bits_per_order)
{
	uint32_t order, indx, best_index; /* 'index' the index into lpc_error; index==order-1 since lpc_error[0] is for order==1, lpc_error[1] is for order==2, etc */
	double bits, best_bits, error_scale;

	FLAC__ASSERT(max_order > 0);
	FLAC__ASSERT(total_samples > 0);

	error_scale = 0.5 / (double)total_samples;

	best_index = 0;
	best_bits = (uint32_t)(-1);

	for(indx = 0, order = 1; indx < max_order; indx++, order++) {
		bits = FLAC__lpc_compute_expected_bits_per_residual_sample_with_error_scale(lpc_error[indx], error_scale) * (double)(total_samples - order) + (double)(order * overhead_bits_per_order);
		if(bits < best_bits) {
			best_index = indx;
			best_bits = bits;
		}
	}

	return best_index+1; /* +1 since indx of lpc_error[] is order-1 */
}

#endif /* !defined FLAC__INTEGER_ONLY_LIBRARY */
