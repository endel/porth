// One minimal page per litehtml issue, with the value a browser gives. Prints PASS/FAIL per check.
#include "litehtml/document.h"
#include "litehtml/render_item.h"
#include "grid_test_container.h"
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>
using namespace litehtml;

struct host : grid_test_container
{
    std::vector<float> stops;
    uint_ptr create_font(const font_description& d, const document*, font_metrics* m) override
    {
        m->font_size = d.size;
        m->height    = d.size;
        m->ascent    = d.size * 3 / 4;
        m->descent   = d.size / 4;
        m->x_height  = d.size / 2;
        m->ch_width  = 8;
        return 1;
    }
    void draw_linear_gradient(uint_ptr, const background_layer&, const background_layer::linear_gradient& g,
                              const clipping*) override
    {
        stops.clear();
        for(const auto& p : g.color_points) stops.push_back(p.offset);
    }
};

static int failed = 0;
static void expect(const char* what, float got, float want)
{
    const bool ok = std::fabs(got - want) < 0.51f;
    if(!ok) failed++;
    std::printf("  %s %-34s got %7.2f  browser %7.2f\n", ok ? "PASS" : "FAIL", what, got, want);
}
static document::ptr page(host& h, const std::string& body)
{
    auto doc = document::createFromString("<!doctype html><style>body{margin:0}</style>" + body, &h);
    doc->render(800);
    return doc;
}
static position box(const document::ptr& doc, const char* sel)
{
    return doc->root()->select_one(sel)->get_placement();
}

int main(int argc, char** argv)
{
    const std::string only = argc > 1 ? argv[1] : "";
    const auto run = [&](const char* name) { if(!only.empty() && only != name) return false; std::printf("%s\n", name); return true; };
    host h;

    if(run("flex-column-min-height"))
    {
        auto d = page(h, "<div id=c style='display:flex;flex-direction:column;justify-content:center;min-height:50px'>"
                         "<div id=i style='height:120px;flex-shrink:0'></div></div><div id=after style='height:10px'></div>");
        expect("container height", box(d, "#c").height, 120);
        expect("item top", box(d, "#i").y, 0);
        expect("next sibling top", box(d, "#after").y, 120);
    }
    if(run("flex-column-max-height"))
    {
        auto d = page(h, "<div id=c style='display:flex;flex-direction:column;max-height:100px;width:200px'>"
                         "<div id=h style='height:20px;flex-shrink:0'></div>"
                         "<div id=b style='overflow:auto'><div style='height:300px'></div></div></div>");
        expect("container height", box(d, "#c").height, 100);
        expect("scroller left", box(d, "#b").x, 0);
        expect("scroller top", box(d, "#b").y, 20);
        expect("scroller height", box(d, "#b").height, 80);
        d = page(h, "<div id=c style='display:flex;flex-direction:column;max-height:300px;width:200px'>"
                    "<div style='height:50px'></div><div id=b style='flex:1'><div style='height:30px'></div></div></div>");
        expect("container height, holding less", box(d, "#c").height, 80);
        expect("grown item height", box(d, "#b").height, 30);
        d = page(h, "<div id=c style='display:flex;flex-direction:column;height:100px;max-height:300px;width:200px'>"
                    "<div style='height:20px'></div><div id=b style='flex:1'></div></div>");
        expect("grown item, height below max", box(d, "#b").height, 80);
    }
    if(run("flex-column-percent-width"))
    {
        auto d = page(h, "<div id=c style='display:flex;flex-direction:column;align-items:flex-start;"
                         "box-sizing:border-box;width:200px;padding:20px'>"
                         "<div id=i style='width:100%;height:10px'></div><div id=j style='width:50%;height:10px'></div></div>");
        expect("container content width", box(d, "#c").width, 160);
        expect("100% item width", box(d, "#i").width, 160);
        expect("50% item width", box(d, "#j").width, 80);
    }
    if(run("overflow-hidden-min-content"))
    {
        auto d = page(h, "<div style='display:flex;width:400px'><div style='flex:1;min-width:0'>text</div>"
                         "<div id=s><div id=b style='display:inline-flex;overflow:hidden'>"
                         "<span style='flex:1;white-space:nowrap'>Go to the track</span></div></div></div>");
        expect("flex item holding the clipped box", box(d, "#s").width, 120);
        expect("clipped inline-flex box width", box(d, "#b").width, 120);
    }
    if(run("grid-item-min-height"))
    {
        auto d = page(h, "<div id=g style='display:grid;height:180px'><div id=i style='min-height:0'>"
                         "<div style='height:500px'></div></div></div>"
                         "<div id=g2 style='display:grid;height:100px'><div id=i2 style='min-height:120px'>"
                         "<div style='height:500px'></div></div></div>"
                         "<div id=g3 style='display:grid'><div id=i3 style='min-height:0'>"
                         "<div style='height:500px'></div></div></div>");
        expect("min-height:0 item, grid 180", box(d, "#i").height, 180);
        expect("min-height:120 item, grid 100", box(d, "#i2").height, 120);
        expect("min-height:0 item, auto grid", box(d, "#i3").height, 500);
    }
    if(run("subgrid-row-content"))
    {
        auto d = page(h, "<div id=g style='display:grid;grid-template-columns:100px 100px;grid-template-rows:auto auto;width:200px'>"
                         "<div id=s style='grid-row:span 2;display:grid;grid-template-rows:subgrid'>"
                         "<div id=a><div style='height:80px'></div></div><div id=b><div style='height:20px'></div></div></div>"
                         "<div id=x><div style='height:30px'></div></div></div>");
        expect("grid height", box(d, "#g").height, 100);
        expect("first subgrid item height", box(d, "#a").height, 80);
        expect("second subgrid item top", box(d, "#b").y, 80);
    }
    if(run("gradient-stop-positions"))
    {
        const auto stops = [&](const char* gradient) {
            auto d = page(h, std::string("<div style='height:100px;background:") + gradient + "'></div>");
            h.stops.clear();
            position clip(0, 0, 800, 600);
            d->draw(0, 0, 0, &clip);
            return h.stops;
        };
        auto a = stops("linear-gradient(red 0 50%, blue 0 100%)");
        std::printf("  stops:"); for(float v : a) std::printf(" %.3f", v); std::printf("\n");
        expect("hard edge: count", (float) a.size(), 4);
        if(a.size() == 4) { expect("hard edge: 3rd stop (placed at 0)", a[2], 0.5f); a[2] *= 100; expect("  (x100)", a[2], 50); }
        auto b = stops("linear-gradient(red 20%, yellow, lime, blue 80%)");
        std::printf("  stops:"); for(float v : b) std::printf(" %.3f", v); std::printf("\n");
        for(float& v : b) v *= 100;
        expect("spread: count", (float) b.size(), 6);
        if(b.size() == 6) { expect("spread: yellow", b[2], 40); expect("spread: lime", b[3], 60); }
    }
    if(run("atomic-line-strut"))
    {
        auto d = page(h, "<div id=d><span style='display:inline-block;width:50px;height:50px'></span></div>"
                         "<div id=t>x<span style='display:inline-block;width:50px;height:50px'></span></div>");
        expect("line with only an inline-block", box(d, "#d").height, 54);
        expect("same line with text", box(d, "#t").height, 54);
    }
    std::printf("%d failed\n", failed);
    return failed != 0;
}
