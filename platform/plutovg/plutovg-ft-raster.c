// porth: plutovg's source/plutovg-ft-raster.c (the version build.zig.zon names), built in its place. The spans are the
// same; what differs is where a row's cells are kept while the outline is walked: in an array, with a bit for each one
// touched, where FreeType has a sorted list that is searched for every pixel a line crosses. Long thin lines, most
// strokes, cost half as much; no shape is rasterized twice for want of cells.
/***************************************************************************/
/*                                                                         */
/*  ftgrays.c                                                              */
/*                                                                         */
/*    A new `perfect' anti-aliasing renderer (body).                       */
/*                                                                         */
/*  Copyright 2000-2003, 2005-2014 by                                      */
/*  David Turner, Robert Wilhelm, and Werner Lemberg.                      */
/*                                                                         */
/*  This file is part of the FreeType project, and may only be used,       */
/*  modified, and distributed under the terms of the FreeType project      */
/*  license, FTL.TXT.  By continuing to use, modify, or distribute     */
/*  this file you indicate that you have read the license and              */
/*  understand and accept it fully.                                        */
/*                                                                         */
/***************************************************************************/

/*************************************************************************/
/*                                                                       */
/* This is a new anti-aliasing scan-converter for FreeType 2.  The       */
/* algorithm used here is _very_ different from the one in the standard  */
/* `ftraster' module.  Actually, `ftgrays' computes the _exact_          */
/* coverage of the outline on each pixel cell.                           */
/*                                                                       */
/* It is based on ideas that I initially found in Raph Levien's          */
/* excellent LibArt graphics library (see http://www.levien.com/libart   */
/* for more information, though the web pages do not tell anything       */
/* about the renderer; you'll have to dive into the source code to       */
/* understand how it works).                                             */
/*                                                                       */
/* Note, however, that this is a _very_ different implementation         */
/* compared to Raph's.  Coverage information is stored in a very         */
/* different way, and I don't use sorted vector paths.  Also, it doesn't */
/* use floating point values.                                            */
/*                                                                       */
/* This renderer has the following advantages:                           */
/*                                                                       */
/* - It doesn't need an intermediate bitmap.  Instead, one can supply a  */
/*   callback function that will be called by the renderer to draw gray  */
/*   spans on any target surface.  You can thus do direct composition on */
/*   any kind of bitmap, provided that you give the renderer the right   */
/*   callback.                                                           */
/*                                                                       */
/* - A perfect anti-aliaser, i.e., it computes the _exact_ coverage on   */
/*   each pixel cell.                                                    */
/*                                                                       */
/* - It performs a single pass on the outline (the `standard' FT2        */
/*   renderer makes two passes).                                         */
/*                                                                       */
/* - It can easily be modified to render to _any_ number of gray levels  */
/*   cheaply.                                                            */
/*                                                                       */
/* - For small (< 20) pixel sizes, it is faster than the standard        */
/*   renderer.                                                           */
/*                                                                       */
/*************************************************************************/

#include "plutovg-ft-raster.h"
#include "plutovg-ft-math.h"

#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#define ErrRaster_Invalid_Outline   -1
#define ErrRaster_OutOfMemory       -6

#define RAS_ARG   PWorker  worker
#define RAS_ARG_  PWorker  worker,

#define RAS_VAR   worker
#define RAS_VAR_  worker,

#define ras       (*worker)

  /* must be at least 6 bits! */
#define PIXEL_BITS  8

#define ONE_PIXEL       ( 1L << PIXEL_BITS )
#define TRUNC( x )      (TPos)( (x) >> PIXEL_BITS )
#define FRACT( x )      (TPos)( (x) & ( ONE_PIXEL - 1 ) )

#if PIXEL_BITS >= 6
#define UPSCALE( x )    ( (x) * ( ONE_PIXEL >> 6 ) )
#define DOWNSCALE( x )  ( (x) >> ( PIXEL_BITS - 6 ) )
#else
#define UPSCALE( x )    ( (x) >> ( 6 - PIXEL_BITS ) )
#define DOWNSCALE( x )  ( (x) * ( 64 >> PIXEL_BITS ) )
#endif

/* Compute `dividend / divisor' and return both its quotient and     */
/* remainder, cast to a specific type.  This macro also ensures that */
/* the remainder is always positive.                                 */
#define PVG_FT_DIV_MOD( type, dividend, divisor, quotient, remainder ) \
PVG_FT_BEGIN_STMNT                                                   \
  (quotient)  = (type)( (dividend) / (divisor) );                \
  (remainder) = (type)( (dividend) % (divisor) );                \
  if ( (remainder) < 0 )                                         \
  {                                                              \
    (quotient)--;                                                \
    (remainder) += (type)(divisor);                              \
  }                                                              \
PVG_FT_END_STMNT

  /*************************************************************************/
  /*                                                                       */
  /*   TYPE DEFINITIONS                                                    */
  /*                                                                       */

  typedef ptrdiff_t  TPos;     /* sub-pixel coordinate, 64 bits also where long has 32 */

  /* how many spans are gathered before they are handed on, at the end of a row */
#define GRAY_SPANS  1024


  /* what the outline adds to a pixel: its cover in the upper 28 bits, its area below, so that one addition does both */
  typedef long long  TCell;

#define CELL_SHIFT  36
#define CELL( cover, area )  ( (TCell)( cover ) * ( 1LL << CELL_SHIFT ) + (TCell)( area ) )
#define CELL_AREA( c )       ( (TCell)( (unsigned long long)( c ) << ( 64 - CELL_SHIFT ) ) >> ( 64 - CELL_SHIFT ) )

  typedef struct  TWorker_
  {
    TPos    min_ex, max_ex;
    TPos    min_ey, max_ey;
    TPos    count_ex, count_ey;

    /* the band's cells, `stride' a row: one left of the region, its own, two right of it that are never drawn; */
    /* and a bit for each that was added to, `words' a row                                                      */
    TCell*               cells;
    unsigned long long*  bits;
    TPos                 stride, words;

    TPos    x,  y;

    PVG_FT_Outline  outline;
    PVG_FT_BBox     clip_box;

    int clip_flags;
    int clipping;

    /* room for GRAY_SPANS and one row more */
    PVG_FT_Span*  spans;
    TPos          num_spans;

    PVG_FT_Raster_Span_Func  render_span;
    void*                render_span_data;

  } TWorker, *PWorker;


  /*************************************************************************/
  /*                                                                       */
  /* Compute the outline bounding box.                                     */
  /*                                                                       */
  static void
  gray_compute_cbox( RAS_ARG )
  {
    PVG_FT_Outline*  outline = &ras.outline;
    PVG_FT_Vector*   vec     = outline->points;
    PVG_FT_Vector*   limit   = vec + outline->n_points;


    if ( outline->n_points <= 0 )
    {
      ras.min_ex = ras.max_ex = 0;
      ras.min_ey = ras.max_ey = 0;
      return;
    }

    ras.min_ex = ras.max_ex = vec->x;
    ras.min_ey = ras.max_ey = vec->y;

    vec++;

    for ( ; vec < limit; vec++ )
    {
      TPos  x = vec->x;
      TPos  y = vec->y;


      if ( x < ras.min_ex ) ras.min_ex = x;
      if ( x > ras.max_ex ) ras.max_ex = x;
      if ( y < ras.min_ey ) ras.min_ey = y;
      if ( y > ras.max_ey ) ras.max_ey = y;
    }

    /* truncate the bounding box to integer pixels */
    ras.min_ex = ras.min_ex >> 6;
    ras.min_ey = ras.min_ey >> 6;
    ras.max_ex = ( ras.max_ex + 63 ) >> 6;
    ras.max_ey = ( ras.max_ey + 63 ) >> 6;
  }


  /* a segment inside one row, its y from y1 to y2 (0 to ONE_PIXEL): x is counted from the region's left */
  static inline void
  gray_render_scanline( TCell* restrict               cells,
                        unsigned long long* restrict  bits,
                        TPos  x1, TPos  y1, TPos  x2, TPos  y2 )
  {
    TPos  ex1 = TRUNC( x1 ) + 1, ex2 = TRUNC( x2 ) + 1, fx1, fx2, dx, dy, p, first, delta, mod, incr;


    if ( y1 == y2 )
      return;

    fx1 = FRACT( x1 );
    fx2 = FRACT( x2 );
    dy  = y2 - y1;

    if ( ex1 == ex2 )
    {
      cells[ex1]     += CELL( dy, ( fx1 + fx2 ) * dy );
      bits[ex1 >> 6] |= 1ULL << ( ex1 & 63 );
      return;
    }

    dx = x2 - x1;
    if ( dx > 0 )
    {
      p     = ( ONE_PIXEL - fx1 ) * dy;
      first = ONE_PIXEL;
      incr  = 1;
    }
    else
    {
      p     = fx1 * dy;
      first = 0;
      incr  = -1;
      dx    = -dx;
    }

    PVG_FT_DIV_MOD( TPos, p, dx, delta, mod );

    cells[ex1]     += CELL( delta, ( fx1 + first ) * delta );
    bits[ex1 >> 6] |= 1ULL << ( ex1 & 63 );
    dy             -= delta;
    ex1            += incr;

    if ( ex1 != ex2 )
    {
      TPos  lift, rem;


      p = ONE_PIXEL * ( y2 - y1 );
      PVG_FT_DIV_MOD( TPos, p, dx, lift, rem );

      do
      {
        delta = lift;
        mod  += rem;
        if ( mod >= dx )
        {
          mod -= dx;
          delta++;
        }

        cells[ex1]     += (TCell)delta * CELL( 1, ONE_PIXEL );
        bits[ex1 >> 6] |= 1ULL << ( ex1 & 63 );
        dy             -= delta;
        ex1            += incr;
      } while ( ex1 != ex2 );
    }

    cells[ex2]     += CELL( dy, ( ONE_PIXEL - first + fx2 ) * dy );
    bits[ex2 >> 6] |= 1ULL << ( ex2 & 63 );
  }


  static void
  gray_render_line( RAS_ARG_ TPos  from_x, TPos  from_y, TPos  to_x, TPos  to_y )
  {
    TPos                 ey1, ey2, fy1, fy2, dx, dy, p, delta, mod, first, incr, x, x2, lift, rem, n, most;
    const TPos           rows = ras.count_ey;
    TCell*               cells;
    unsigned long long*  bits;


    from_x -= ras.min_ex * ONE_PIXEL;
    to_x   -= ras.min_ex * ONE_PIXEL;
    ey1     = TRUNC( from_y ) - ras.min_ey;
    ey2     = TRUNC( to_y ) - ras.min_ey;

    /* above or below the band */
    if ( ( ey1 >= rows && ey2 >= rows ) || ( ey1 < 0 && ey2 < 0 ) )
      return;

    fy1 = FRACT( from_y );
    fy2 = FRACT( to_y );

#define ROW( y )  ( ras.cells + ( y ) * ras.stride ), ( ras.bits + ( y ) * ras.words )

    if ( ey1 == ey2 )
    {
      gray_render_scanline( ROW( ey1 ), from_x, fy1, to_x, fy2 );
      return;
    }

    dx = to_x - from_x;
    dy = to_y - from_y;

    if ( dy > 0 )
    {
      p     = ( ONE_PIXEL - fy1 ) * dx;
      first = ONE_PIXEL;
      incr  = 1;
    }
    else
    {
      p     = fy1 * dx;
      first = 0;
      incr  = -1;
      dy    = -dy;
    }

    PVG_FT_DIV_MOD( TPos, p, dy, delta, mod );
    p = ONE_PIXEL * dx;
    PVG_FT_DIV_MOD( TPos, p, dy, lift, rem );

    x = from_x + delta;
    if ( (size_t)ey1 < (size_t)rows )
      gray_render_scanline( ROW( ey1 ), from_x, fy1, x, first );
    ey1 += incr;

    /* rows outside the band on the way to it, passed at once */
    n    = incr > 0 ? -ey1 : ey1 - ( rows - 1 );
    most = incr > 0 ? ey2 - ey1 : ey1 - ey2;
    if ( n > most )
      n = most;
    if ( n > 0 )
    {
      mod += n * rem;
      x   += n * lift + mod / dy;
      mod %= dy;
      ey1 += n * incr;
    }

    /* rows crossed from side to side: those of them in the band */
    if ( incr > 0 )
      n = ( ey2 < rows ? ey2 : rows ) - ey1;
    else
      n = ey1 - ( ey2 > -1 ? ey2 : -1 );
    if ( n > 0 )
    {
      const TPos  stride = incr * ras.stride, words = incr * ras.words, height = incr * ONE_PIXEL;


      cells = ras.cells + ey1 * ras.stride;
      bits  = ras.bits + ey1 * ras.words;
      ey1  += n * incr;
      do
      {
        TPos  ex1, ex2, fx1, fx2, wide;


        x2   = x + lift;
        mod += rem;
        if ( mod >= dy )
        {
          mod -= dy;
          x2++;
        }

        ex1  = TRUNC( x ) + 1;
        ex2  = TRUNC( x2 ) + 1;
        fx1  = FRACT( x );
        fx2  = FRACT( x2 );
        wide = x2 - x;
        if ( ex1 == ex2 )
        {
          cells[ex1]     += height * CELL( 1, fx1 + fx2 );
          bits[ex1 >> 6] |= 1ULL << ( ex1 & 63 );
        }
        else if ( ex2 - ex1 == 1 || ex1 - ex2 == 1 )
        {
          /* the border between the two is crossed after `part' of the row's height, rounded down */
          const TPos  edge = wide > 0 ? ONE_PIXEL : 0, across = wide > 0 ? ONE_PIXEL - fx1 : fx1, run = wide > 0 ? wide : -wide;
          const TPos  q = across * ONE_PIXEL, part = height > 0 ? q / run : -( ( q + run - 1 ) / run );


          cells[ex1]     += part * CELL( 1, fx1 + edge );
          cells[ex2]     += ( height - part ) * CELL( 1, ONE_PIXEL - edge + fx2 );
          bits[ex1 >> 6] |= 1ULL << ( ex1 & 63 );
          bits[ex2 >> 6] |= 1ULL << ( ex2 & 63 );
        }
        else
          gray_render_scanline( cells, bits, x, ONE_PIXEL - first, x2, first );

        x      = x2;
        cells += stride;
        bits  += words;
      } while ( --n );
    }

    if ( ey1 == ey2 && (size_t)ey1 < (size_t)rows )
      gray_render_scanline( ROW( ey1 ), x, ONE_PIXEL - first, to_x, fy2 );
  }

  static int
  gray_clip_flags( RAS_ARG_ TPos x, TPos y )
  {
      return ((x > ras.clip_box.xMax) << 0) | ((y > ras.clip_box.yMax) << 1) |
             ((x < ras.clip_box.xMin) << 2) | ((y < ras.clip_box.yMin) << 3);
  }

  static int
  gray_clip_vflags( RAS_ARG_ TPos y )
  {
      return ((y > ras.clip_box.yMax) << 1) | ((y < ras.clip_box.yMin) << 3);
  }

  static void
  gray_vline( RAS_ARG_ TPos x1, TPos y1, TPos x2, TPos y2, int f1, int f2 )
  {
      f1 &= 10;
      f2 &= 10;
      if((f1 | f2) == 0) /* Fully visible */
      {
          gray_render_line( RAS_VAR_ x1, y1, x2, y2 );
      }
      else if(f1 == f2) /* Invisible by Y */
      {
          return;
      }
      else
      {
          TPos tx1, ty1, tx2, ty2;
          TPos clip_y1, clip_y2;

          tx1 = x1;
          ty1 = y1;
          tx2 = x2;
          ty2 = y2;

          clip_y1 = ras.clip_box.yMin;
          clip_y2 = ras.clip_box.yMax;

          if(f1 & 8) /* y1 < clip_y1 */
          {
              tx1 = x1 + PVG_FT_MulDiv(clip_y1-y1, x2-x1, y2-y1);
              ty1 = clip_y1;
          }

          if(f1 & 2) /* y1 > clip_y2 */
          {
              tx1 = x1 + PVG_FT_MulDiv(clip_y2-y1, x2-x1, y2-y1);
              ty1 = clip_y2;
          }

          if(f2 & 8) /* y2 < clip_y1 */
          {
              tx2 = x1 + PVG_FT_MulDiv(clip_y1-y1, x2-x1, y2-y1);
              ty2 = clip_y1;
          }

          if(f2 & 2) /* y2 > clip_y2 */
          {
              tx2 = x1 + PVG_FT_MulDiv(clip_y2-y1, x2-x1, y2-y1);
              ty2 = clip_y2;
          }

          gray_render_line( RAS_VAR_ tx1, ty1, tx2, ty2 );
      }
  }

  static void
  gray_line_to( RAS_ARG_ TPos x2, TPos y2 )
  {
      if ( !ras.clipping )
      {
          gray_render_line( RAS_VAR_ ras.x, ras.y, x2, y2 );
      }
      else
      {
          TPos x1, y1, y3, y4;
          TPos clip_x1, clip_x2;
          int f1, f2, f3, f4;

          f1 = ras.clip_flags;
          f2 = gray_clip_flags( RAS_VAR_ x2, y2 );

          if((f1 & 10) == (f2 & 10) && (f1 & 10) != 0) /* Invisible by Y */
          {
              ras.clip_flags = f2;
              goto End;
          }

          x1 = ras.x;
          y1 = ras.y;

          clip_x1 = ras.clip_box.xMin;
          clip_x2 = ras.clip_box.xMax;

          switch(((f1 & 5) << 1) | (f2 & 5))
          {
          case 0: /* Visible by X */
              gray_vline( RAS_VAR_ x1, y1, x2, y2, f1, f2);
              break;

          case 1: /* x2 > clip_x2 */
              y3 = y1 + PVG_FT_MulDiv(clip_x2-x1, y2-y1, x2-x1);
              f3 = gray_clip_vflags( RAS_VAR_ y3 );
              gray_vline( RAS_VAR_ x1, y1, clip_x2, y3, f1, f3);
              gray_vline( RAS_VAR_ clip_x2, y3, clip_x2, y2, f3, f2);
              break;

          case 2: /* x1 > clip_x2 */
              y3 = y1 + PVG_FT_MulDiv(clip_x2-x1, y2-y1, x2-x1);
              f3 = gray_clip_vflags( RAS_VAR_ y3 );
              gray_vline( RAS_VAR_ clip_x2, y1, clip_x2, y3, f1, f3);
              gray_vline( RAS_VAR_ clip_x2, y3, x2, y2, f3, f2);
              break;

          case 3: /* x1 > clip_x2 && x2 > clip_x2 */
              gray_vline( RAS_VAR_ clip_x2, y1, clip_x2, y2, f1, f2);
              break;

          case 4: /* x2 < clip_x1 */
              y3 = y1 + PVG_FT_MulDiv(clip_x1-x1, y2-y1, x2-x1);
              f3 = gray_clip_vflags( RAS_VAR_ y3 );
              gray_vline( RAS_VAR_ x1, y1, clip_x1, y3, f1, f3);
              gray_vline( RAS_VAR_ clip_x1, y3, clip_x1, y2, f3, f2);
              break;

          case 6: /* x1 > clip_x2 && x2 < clip_x1 */
              y3 = y1 + PVG_FT_MulDiv(clip_x2-x1, y2-y1, x2-x1);
              y4 = y1 + PVG_FT_MulDiv(clip_x1-x1, y2-y1, x2-x1);
              f3 = gray_clip_vflags( RAS_VAR_ y3 );
              f4 = gray_clip_vflags( RAS_VAR_ y4 );
              gray_vline( RAS_VAR_ clip_x2, y1, clip_x2, y3, f1, f3);
              gray_vline( RAS_VAR_ clip_x2, y3, clip_x1, y4, f3, f4);
              gray_vline( RAS_VAR_ clip_x1, y4, clip_x1, y2, f4, f2);
              break;

          case 8: /* x1 < clip_x1 */
              y3 = y1 + PVG_FT_MulDiv(clip_x1-x1, y2-y1, x2-x1);
              f3 = gray_clip_vflags( RAS_VAR_ y3 );
              gray_vline( RAS_VAR_ clip_x1, y1, clip_x1, y3, f1, f3);
              gray_vline( RAS_VAR_ clip_x1, y3, x2, y2, f3, f2);
              break;

          case 9:  /* x1 < clip_x1 && x2 > clip_x2 */
              y3 = y1 + PVG_FT_MulDiv(clip_x1-x1, y2-y1, x2-x1);
              y4 = y1 + PVG_FT_MulDiv(clip_x2-x1, y2-y1, x2-x1);
              f3 = gray_clip_vflags( RAS_VAR_ y3 );
              f4 = gray_clip_vflags( RAS_VAR_ y4 );
              gray_vline( RAS_VAR_ clip_x1, y1, clip_x1, y3, f1, f3);
              gray_vline( RAS_VAR_ clip_x1, y3, clip_x2, y4, f3, f4);
              gray_vline( RAS_VAR_ clip_x2, y4, clip_x2, y2, f4, f2);
              break;

          case 12: /* x1 < clip_x1 && x2 < clip_x1 */
              gray_vline( RAS_VAR_ clip_x1, y1, clip_x1, y2, f1, f2);
              break;
          }

          ras.clip_flags = f2;
      }

  End:
      ras.x = x2;
      ras.y = y2;
  }

  static void
  gray_split_conic( PVG_FT_Vector*  base )
  {
    TPos  a, b;


    base[4].x = base[2].x;
    b = base[1].x;
    a = base[3].x = ( base[2].x + b ) / 2;
    b = base[1].x = ( base[0].x + b ) / 2;
    base[2].x = ( a + b ) / 2;

    base[4].y = base[2].y;
    b = base[1].y;
    a = base[3].y = ( base[2].y + b ) / 2;
    b = base[1].y = ( base[0].y + b ) / 2;
    base[2].y = ( a + b ) / 2;
  }


  static void
  gray_render_conic( RAS_ARG_ const PVG_FT_Vector*  control,
                              const PVG_FT_Vector*  to )
  {
    PVG_FT_Vector   bez_stack[16 * 2 + 1];  /* enough to accommodate bisections */
    PVG_FT_Vector*  arc = bez_stack;
    TPos        dx, dy;
    int         draw, split;


    arc[0].x = UPSCALE( to->x );
    arc[0].y = UPSCALE( to->y );
    arc[1].x = UPSCALE( control->x );
    arc[1].y = UPSCALE( control->y );
    arc[2].x = ras.x;
    arc[2].y = ras.y;

    /* short-cut the arc that crosses the current band */
    if ( ( TRUNC( arc[0].y ) >= ras.max_ey &&
           TRUNC( arc[1].y ) >= ras.max_ey &&
           TRUNC( arc[2].y ) >= ras.max_ey ) ||
         ( TRUNC( arc[0].y ) <  ras.min_ey &&
           TRUNC( arc[1].y ) <  ras.min_ey &&
           TRUNC( arc[2].y ) <  ras.min_ey ) )
    {
      if ( ras.clipping )
        ras.clip_flags = gray_clip_flags ( RAS_VAR_ arc[0].x, arc[0].y );
      ras.x = arc[0].x;
      ras.y = arc[0].y;
      return;
    }

    dx = PVG_FT_ABS( arc[2].x + arc[0].x - 2 * arc[1].x );
    dy = PVG_FT_ABS( arc[2].y + arc[0].y - 2 * arc[1].y );
    if ( dx < dy )
      dx = dy;

    /* We can calculate the number of necessary bisections because  */
    /* each bisection predictably reduces deviation exactly 4-fold. */
    /* Even 32-bit deviation would vanish after 16 bisections.      */
    draw = 1;
    while ( dx > ONE_PIXEL / 4 )
    {
      dx >>= 2;
      draw <<= 1;
    }

    /* We use decrement counter to count the total number of segments */
    /* to draw starting from 2^level. Before each draw we split as    */
    /* many times as there are trailing zeros in the counter.         */
    do
    {
      split = 1;
      while ( ( draw & split ) == 0 )
      {
        gray_split_conic( arc );
        arc += 2;
        split <<= 1;
      }

      gray_line_to( RAS_VAR_ arc[0].x, arc[0].y );
      arc -= 2;

    } while ( --draw );
  }


  static void
  gray_split_cubic( PVG_FT_Vector*  base )
  {
    TPos  a, b, c, d;


    base[6].x = base[3].x;
    c = base[1].x;
    d = base[2].x;
    base[1].x = a = ( base[0].x + c ) / 2;
    base[5].x = b = ( base[3].x + d ) / 2;
    c = ( c + d ) / 2;
    base[2].x = a = ( a + c ) / 2;
    base[4].x = b = ( b + c ) / 2;
    base[3].x = ( a + b ) / 2;

    base[6].y = base[3].y;
    c = base[1].y;
    d = base[2].y;
    base[1].y = a = ( base[0].y + c ) / 2;
    base[5].y = b = ( base[3].y + d ) / 2;
    c = ( c + d ) / 2;
    base[2].y = a = ( a + c ) / 2;
    base[4].y = b = ( b + c ) / 2;
    base[3].y = ( a + b ) / 2;
  }


  static void
  gray_render_cubic( RAS_ARG_ const PVG_FT_Vector*  control1,
                              const PVG_FT_Vector*  control2,
                              const PVG_FT_Vector*  to )
  {
    PVG_FT_Vector   bez_stack[16 * 3 + 1];  /* enough to accommodate bisections */
    PVG_FT_Vector*  arc = bez_stack;
    PVG_FT_Vector*  limit = bez_stack + 45;
    TPos        dx, dy, dx_, dy_;
    TPos        dx1, dy1, dx2, dy2;
    TPos        L, s, s_limit;


    arc[0].x = UPSCALE( to->x );
    arc[0].y = UPSCALE( to->y );
    arc[1].x = UPSCALE( control2->x );
    arc[1].y = UPSCALE( control2->y );
    arc[2].x = UPSCALE( control1->x );
    arc[2].y = UPSCALE( control1->y );
    arc[3].x = ras.x;
    arc[3].y = ras.y;

    /* short-cut the arc that crosses the current band */
    if ( ( TRUNC( arc[0].y ) >= ras.max_ey &&
           TRUNC( arc[1].y ) >= ras.max_ey &&
           TRUNC( arc[2].y ) >= ras.max_ey &&
           TRUNC( arc[3].y ) >= ras.max_ey ) ||
         ( TRUNC( arc[0].y ) <  ras.min_ey &&
           TRUNC( arc[1].y ) <  ras.min_ey &&
           TRUNC( arc[2].y ) <  ras.min_ey &&
           TRUNC( arc[3].y ) <  ras.min_ey ) )
    {
      if ( ras.clipping )
        ras.clip_flags = gray_clip_flags ( RAS_VAR_ arc[0].x, arc[0].y );
      ras.x = arc[0].x;
      ras.y = arc[0].y;
      return;
    }

    for (;;)
    {
      /* Decide whether to split or draw. See `Rapid Termination          */
      /* Evaluation for Recursive Subdivision of Bezier Curves' by Thomas */
      /* F. Hain, at                                                      */
      /* http://www.cis.southalabama.edu/~hain/general/Publications/Bezier/Camera-ready%20CISST02%202.pdf */


      /* dx and dy are x and y components of the P0-P3 chord vector. */
      dx = dx_ = arc[3].x - arc[0].x;
      dy = dy_ = arc[3].y - arc[0].y;

      L = PVG_FT_HYPOT( dx_, dy_ );

      /* Avoid possible arithmetic overflow below by splitting. */
      if ( L >= (1 << 23) )
        goto Split;

      /* Max deviation may be as much as (s/L) * 3/4 (if Hain's v = 1). */
      s_limit = L * (TPos)( ONE_PIXEL / 6 );

      /* s is L * the perpendicular distance from P1 to the line P0-P3. */
      dx1 = arc[1].x - arc[0].x;
      dy1 = arc[1].y - arc[0].y;
      s = PVG_FT_ABS( dy * dx1 - dx * dy1 );

      if ( s > s_limit )
        goto Split;

      /* s is L * the perpendicular distance from P2 to the line P0-P3. */
      dx2 = arc[2].x - arc[0].x;
      dy2 = arc[2].y - arc[0].y;
      s = PVG_FT_ABS( dy * dx2 - dx * dy2 );

      if ( s > s_limit )
        goto Split;

      /* Split super curvy segments where the off points are so far
         from the chord that the angles P0-P1-P3 or P0-P2-P3 become
         acute as detected by appropriate dot products. */
      if ( dx1 * ( dx1 - dx ) + dy1 * ( dy1 - dy ) > 0 ||
           dx2 * ( dx2 - dx ) + dy2 * ( dy2 - dy ) > 0 )
        goto Split;

      gray_line_to( RAS_VAR_ arc[0].x, arc[0].y );

      if ( arc == bez_stack )
        return;

      arc -= 3;
      continue;

    Split:
      if( arc == limit )
        return;
      gray_split_cubic( arc );
      arc += 3;
    }
  }



  static int
  gray_move_to( const PVG_FT_Vector*  to,
                PWorker           worker )
  {
    TPos  x, y;


    x = UPSCALE( to->x );
    y = UPSCALE( to->y );

    if ( ras.clipping )
        ras.clip_flags = gray_clip_flags( worker, x, y );
    ras.x = x;
    ras.y = y;
    return 0;
  }


  /* an area as a coverage of 0 to 255 */
  static inline int
  gray_coverage( TCell  area, int  even_odd )
  {
    TCell  c = area >> ( PIXEL_BITS * 2 + 1 - 8 );


    if ( c < 0 )
      c = -c;
    if ( even_odd )
    {
      c &= 511;
      if ( c > 256 )
        c = 512 - c;
    }
    return c > 255 ? 255 : (int)c;
  }


  /* the band's cells drawn, and emptied for the next; made once for each fill rule */
  __attribute__(( always_inline )) static inline void
  gray_sweep_rows( RAS_ARG_ int  even_odd )
  {
    const TPos           left = ras.min_ex, count = ras.count_ex, words = ras.words;
    TCell*               cells = ras.cells + 1;
    unsigned long long*  bits  = ras.bits;
    PVG_FT_Span*         span  = ras.spans + ras.num_spans; /* the next one */
    int                  y;


    for ( y = (int)ras.min_ey; y < ras.max_ey; y++, cells += ras.stride, bits += words )
    {
      unsigned long long  m     = 0;
      TPos                w     = -1;
      TCell               cover = 0;
      TPos                x     = 0;     /* drawn up to here */
      TPos                end   = -1;    /* where the row's last span ends, and its coverage */
      int                 last  = 0;


      if ( span - ras.spans >= GRAY_SPANS )
      {
        ras.render_span( (int)( span - ras.spans ), ras.spans, ras.render_span_data );
        span = ras.spans;
      }

#define SPAN( at, area, n )                          \
      do                                             \
      {                                              \
        const int  c = gray_coverage( area, even_odd ); \
        if ( c )                                     \
        {                                            \
          if ( ( at ) == end && c == last )          \
            span[-1].len += (int)( n );              \
          else                                       \
          {                                          \
            span->x        = (int)( ( at ) + left ); \
            span->len      = (int)( n );             \
            span->y        = y;                      \
            span->coverage = (unsigned char)c;       \
            span++;                                  \
            last = c;                                \
          }                                          \
          end = ( at ) + ( n );                      \
        }                                            \
      } while ( 0 )

      for ( ;; )
      {
        TPos   ex;
        TCell  cell, area;


        if ( !m )
        {
          /* most of a wide row is empty */
          while ( words - w > 4 && !( bits[w + 1] | bits[w + 2] | bits[w + 3] | bits[w + 4] ) )
            w += 4;
          do
            w++;
          while ( w < words && !bits[w] );
          if ( w >= words )
            break;
          m       = bits[w];
          bits[w] = 0;
        }

        ex        = w * 64 + __builtin_ctzll( m ) - 1;
        m        &= m - 1;
        cell      = cells[ex];
        area      = CELL_AREA( cell );
        cells[ex] = 0;
        if ( ex >= count )
          continue;

        if ( cover != 0 && ex > x )
          SPAN( x, cover * ( ONE_PIXEL * 2 ), ex - x );

        cover += ( cell - area ) >> CELL_SHIFT;
        if ( ex >= 0 )
          SPAN( ex, cover * ( ONE_PIXEL * 2 ) - area, 1 );
        x = ex + 1;
      }

      if ( cover != 0 && count > x )
        SPAN( x, cover * ( ONE_PIXEL * 2 ), count - x );
#undef SPAN
    }

    ras.num_spans = span - ras.spans;
  }


  static void
  gray_sweep( RAS_ARG )
  {
    if ( ras.outline.flags & PVG_FT_OUTLINE_EVEN_ODD_FILL )
      gray_sweep_rows( RAS_VAR_ 1 );
    else
      gray_sweep_rows( RAS_VAR_ 0 );
  }

PVG_FT_Error PVG_FT_Outline_Check(PVG_FT_Outline* outline)
{
    if (outline) {
        PVG_FT_Int n_points = outline->n_points;
        PVG_FT_Int n_contours = outline->n_contours;
        PVG_FT_Int end0, end;
        PVG_FT_Int n;

        /* empty glyph? */
        if (n_points == 0 && n_contours == 0) return 0;

        /* check point and contour counts */
        if (n_points <= 0 || n_contours <= 0) goto Bad;

        end0 = end = -1;
        for (n = 0; n < n_contours; n++) {
            end = outline->contours[n];

            /* note that we don't accept empty contours */
            if (end <= end0 || end >= n_points) goto Bad;

            end0 = end;
        }

        if (end != n_points - 1) goto Bad;

        /* XXX: check the tags array */
        return 0;
    }

Bad:
    return ErrRaster_Invalid_Outline;
}

void PVG_FT_Outline_Get_CBox(const PVG_FT_Outline* outline, PVG_FT_BBox* acbox)
{
    PVG_FT_Pos xMin, yMin, xMax, yMax;

    if (outline && acbox) {
        if (outline->n_points == 0) {
            xMin = 0;
            yMin = 0;
            xMax = 0;
            yMax = 0;
        } else {
            PVG_FT_Vector* vec = outline->points;
            PVG_FT_Vector* limit = vec + outline->n_points;

            xMin = xMax = vec->x;
            yMin = yMax = vec->y;
            vec++;

            for (; vec < limit; vec++) {
                PVG_FT_Pos x, y;

                x = vec->x;
                if (x < xMin) xMin = x;
                if (x > xMax) xMax = x;

                y = vec->y;
                if (y < yMin) yMin = y;
                if (y > yMax) yMax = y;
            }
        }
        acbox->xMin = xMin;
        acbox->xMax = xMax;
        acbox->yMin = yMin;
        acbox->yMax = yMax;
    }
}

  /*************************************************************************/
  /*                                                                       */
  /*  The following function should only compile in stand_alone mode,      */
  /*  i.e., when building this component without the rest of FreeType.     */
  /*                                                                       */
  /*************************************************************************/

  /*************************************************************************/
  /*                                                                       */
  /* <Function>                                                            */
  /*    PVG_FT_Outline_Decompose                                               */
  /*                                                                       */
  /* <Description>                                                         */
  /*    Walks over an outline's structure to decompose it into individual  */
  /*    segments and Bezier arcs.  This function is also able to emit      */
  /*    `move to' and `close to' operations to indicate the start and end  */
  /*    of new contours in the outline.                                    */
  /*                                                                       */
  /* <Input>                                                               */
  /*    outline        :: A pointer to the source target.                  */
  /*                                                                       */
  /*    user           :: A typeless pointer which is passed to each       */
  /*                      emitter during the decomposition.  It can be     */
  /*                      used to store the state during the               */
  /*                      decomposition.                                   */
  /*                                                                       */
  /* <Return>                                                              */
  /*    Error code.  0 means success.                                      */
  /*                                                                       */
  static
  int  PVG_FT_Outline_Decompose( const PVG_FT_Outline*        outline,
                                void*                       user )
  {
#undef SCALED
#define SCALED( x )  (x)

    PVG_FT_Vector   v_last;
    PVG_FT_Vector   v_control;
    PVG_FT_Vector   v_start;

    PVG_FT_Vector*  point;
    PVG_FT_Vector*  limit;
    char*       tags;

    int   n;         /* index of contour in outline     */
    int   first;     /* index of first point in contour */
    int   error;
    char  tag;       /* current point's state           */

    if ( !outline )
      return ErrRaster_Invalid_Outline;

    first = 0;

    for ( n = 0; n < outline->n_contours; n++ )
    {
      int  last;  /* index of last point in contour */


      last  = outline->contours[n];
      if ( last < 0 )
        goto Invalid_Outline;
      limit = outline->points + last;

      v_start   = outline->points[first];
      v_start.x = SCALED( v_start.x );
      v_start.y = SCALED( v_start.y );

      v_last   = outline->points[last];
      v_last.x = SCALED( v_last.x );
      v_last.y = SCALED( v_last.y );

      v_control = v_start;

      point = outline->points + first;
      tags  = outline->tags  + first;
      tag   = PVG_FT_CURVE_TAG( tags[0] );

      /* A contour cannot start with a cubic control point! */
      if ( tag == PVG_FT_CURVE_TAG_CUBIC )
        goto Invalid_Outline;

      /* check first point to determine origin */
      if ( tag == PVG_FT_CURVE_TAG_CONIC )
      {
        /* first point is conic control.  Yes, this happens. */
        if ( PVG_FT_CURVE_TAG( outline->tags[last] ) == PVG_FT_CURVE_TAG_ON )
        {
          /* start at last point if it is on the curve */
          v_start = v_last;
          limit--;
        }
        else
        {
          /* if both first and last points are conic,         */
          /* start at their middle and record its position    */
          /* for closure                                      */
          v_start.x = ( v_start.x + v_last.x ) / 2;
          v_start.y = ( v_start.y + v_last.y ) / 2;

          v_last = v_start;
        }
        point--;
        tags--;
      }

      error = gray_move_to( &v_start, user );
      if ( error )
        goto Exit;

      while ( point < limit )
      {
        point++;
        tags++;

        tag = PVG_FT_CURVE_TAG( tags[0] );
        switch ( tag )
        {
        case PVG_FT_CURVE_TAG_ON:  /* emit a single line_to */
          {
            PVG_FT_Vector  vec;


            vec.x = SCALED( point->x );
            vec.y = SCALED( point->y );

            gray_line_to(user, UPSCALE(vec.x), UPSCALE(vec.y));
            continue;
          }

        case PVG_FT_CURVE_TAG_CONIC:  /* consume conic arcs */
          {
            v_control.x = SCALED( point->x );
            v_control.y = SCALED( point->y );

          Do_Conic:
            if ( point < limit )
            {
              PVG_FT_Vector  vec;
              PVG_FT_Vector  v_middle;


              point++;
              tags++;
              tag = PVG_FT_CURVE_TAG( tags[0] );

              vec.x = SCALED( point->x );
              vec.y = SCALED( point->y );

              if ( tag == PVG_FT_CURVE_TAG_ON )
              {
                gray_render_conic(user, &v_control, &vec);
                continue;
              }

              if ( tag != PVG_FT_CURVE_TAG_CONIC )
                goto Invalid_Outline;

              v_middle.x = ( v_control.x + vec.x ) / 2;
              v_middle.y = ( v_control.y + vec.y ) / 2;

              gray_render_conic(user, &v_control, &v_middle);

              v_control = vec;
              goto Do_Conic;
            }

            gray_render_conic(user, &v_control, &v_start);
            goto Close;
          }

        default:  /* PVG_FT_CURVE_TAG_CUBIC */
          {
            PVG_FT_Vector  vec1, vec2;


            if ( point + 1 > limit                             ||
                 PVG_FT_CURVE_TAG( tags[1] ) != PVG_FT_CURVE_TAG_CUBIC )
              goto Invalid_Outline;

            point += 2;
            tags  += 2;

            vec1.x = SCALED( point[-2].x );
            vec1.y = SCALED( point[-2].y );

            vec2.x = SCALED( point[-1].x );
            vec2.y = SCALED( point[-1].y );

            if ( point <= limit )
            {
              PVG_FT_Vector  vec;


              vec.x = SCALED( point->x );
              vec.y = SCALED( point->y );

              gray_render_cubic(user, &vec1, &vec2, &vec);
              continue;
            }

            gray_render_cubic(user, &vec1, &vec2, &v_start);
            goto Close;
          }
        }
      }

      /* close the contour with a line segment */
      gray_line_to(user, UPSCALE(v_start.x), UPSCALE(v_start.y));

   Close:
      first = last + 1;
    }

    return 0;

  Exit:
    return error;

  Invalid_Outline:
    return ErrRaster_Invalid_Outline;
  }

  /* each thread's cells, all empty between two shapes: as many rows at a time as fit (one always does); and its spans */
#define GRAY_POOL_CELLS  ( 1 << 17 )

  static _Thread_local TCell*        gray_pool;
  static _Thread_local TPos          gray_pool_cells;
  static _Thread_local PVG_FT_Span*  gray_spans;
  static _Thread_local TPos          gray_spans_count;

  static int
  gray_convert_glyph( RAS_ARG )
  {
    PVG_FT_BBox*  clip = &ras.clip_box;
    TPos          min, max_y, rows, need, spans;


    gray_compute_cbox( RAS_VAR );

    /* clip to target bitmap, exit if nothing to do */
    if ( ras.max_ex <= clip->xMin || ras.min_ex >= clip->xMax ||
         ras.max_ey <= clip->yMin || ras.min_ey >= clip->yMax )
      return 0;

    ras.clip_flags = ras.clipping = 0;

    if ( ras.min_ex < clip->xMin ) {
        ras.min_ex = clip->xMin;
        ras.clipping = 1;
    }

    if ( ras.min_ey < clip->yMin ) {
        ras.min_ey = clip->yMin;
        ras.clipping = 1;
    }

    if ( ras.max_ex > clip->xMax ) {
        ras.max_ex = clip->xMax;
        ras.clipping = 1;
    }

    if ( ras.max_ey > clip->yMax ) {
        ras.max_ey = clip->yMax;
        ras.clipping = 1;
    }

    clip->xMin = (ras.min_ex - 1) * ONE_PIXEL;
    clip->yMin = (ras.min_ey - 1) * ONE_PIXEL;
    clip->xMax = (ras.max_ex + 1) * ONE_PIXEL;
    clip->yMax = (ras.max_ey + 1) * ONE_PIXEL;

    ras.count_ex = ras.max_ex - ras.min_ex;
    ras.stride   = ras.count_ex + 3;
    ras.words    = ( ras.stride + 63 ) >> 6;

    need  = ras.stride + ras.words;
    spans = GRAY_SPANS + 2 * ras.stride;
    if ( gray_pool_cells < need || gray_spans_count < spans )
    {
      const TPos  cells = need > GRAY_POOL_CELLS ? need : GRAY_POOL_CELLS;


      free( gray_pool );
      free( gray_spans );
      gray_pool        = calloc( (size_t)cells, sizeof ( TCell ) );
      gray_spans       = malloc( (size_t)spans * sizeof ( PVG_FT_Span ) );
      gray_pool_cells  = gray_pool ? cells : 0;
      gray_spans_count = gray_spans ? spans : 0;
      if ( !gray_pool || !gray_spans )
        return ErrRaster_OutOfMemory;
    }

    max_y = ras.max_ey;
    rows  = gray_pool_cells / need;
    if ( rows > max_y - ras.min_ey )
      rows = max_y - ras.min_ey;
    ras.bits  = (unsigned long long*)gray_pool;
    ras.cells = gray_pool + rows * ras.words;
    ras.spans = gray_spans;
    ras.num_spans = 0;

    for ( min = ras.min_ey; min < max_y; min += rows )
    {
      int  error;


      ras.min_ey   = min;
      ras.max_ey   = min + rows < max_y ? min + rows : max_y;
      ras.count_ey = ras.max_ey - min;

      error = PVG_FT_Outline_Decompose( &ras.outline, &ras );
      if ( error )
      {
        memset( gray_pool, 0, (size_t)( rows * need ) * sizeof ( TCell ) );
        return error;
      }
      gray_sweep( RAS_VAR );
    }

    if ( ras.num_spans > 0 )
      ras.render_span( (int)ras.num_spans, ras.spans, ras.render_span_data );

    return 0;
  }


  void
  PVG_FT_Raster_Render( const PVG_FT_Raster_Params*  params )
  {
    const PVG_FT_Outline*  outline = (const PVG_FT_Outline*)params->source;
    TWorker                worker;


    if ( !outline || outline->n_points == 0 || outline->n_contours <= 0 || !outline->contours || !outline->points )
      return;
    if ( outline->n_points != outline->contours[outline->n_contours - 1] + 1 )
      return;
    if ( !( params->flags & PVG_FT_RASTER_FLAG_AA ) || !( params->flags & PVG_FT_RASTER_FLAG_DIRECT ) || !params->gray_spans )
      return;

    if ( params->flags & PVG_FT_RASTER_FLAG_CLIP )
      worker.clip_box = params->clip_box;
    else
    {
      worker.clip_box.xMin = -( 1 << 23 );
      worker.clip_box.yMin = -( 1 << 23 );
      worker.clip_box.xMax =  ( 1 << 23 ) - 1;
      worker.clip_box.yMax =  ( 1 << 23 ) - 1;
    }

    worker.outline          = *outline;
    worker.render_span      = (PVG_FT_Raster_Span_Func)params->gray_spans;
    worker.render_span_data = params->user;
    (void)gray_convert_glyph( &worker );
  }

/* END */
