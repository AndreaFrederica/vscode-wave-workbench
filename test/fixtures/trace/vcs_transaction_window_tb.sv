// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module window_tb;
  reg clk = 0;
  always #1 clk = ~clk;
  longint unsigned primary, noise, a, b, c, d, e, f, g, h, q;
  initial begin
    $dumpfile("window.vcd");
    $dumpvars(0,window_tb.clk);
    primary=$fsdbTrans_create_stream_begin("tb.bus"); $fsdbTrans_create_stream_end(primary);
    noise=$fsdbTrans_create_stream_begin("tb.noise"); $fsdbTrans_create_stream_end(noise);
    a=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(a,"Outer");
    #1 b=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(b,"Brief"); $fsdbTrans_end(b);
    #1 c=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(c,"Middle");
    #1 d=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(d,"Nested"); $fsdbTrans_end(d);
    q=$fsdbTrans_begin(noise,"+type+transaction"); $fsdbTrans_set_label(q,"OtherStream"); $fsdbTrans_end(q);
    $fsdbTrans_add_relation("parent_child",a,q);
    #1 e=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(e,"Open");
    #1 $fsdbTrans_end(c);
    #1 f=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(f,"AtEnd"); $fsdbTrans_end(f);
    #2 $fsdbTrans_end(a);
    #1 g=$fsdbTrans_begin(primary,"+type+transaction"); $fsdbTrans_set_label(g,"Late"); $fsdbTrans_end(g);
    for (int i=0;i<5000;i++) begin
      #1 h=$fsdbTrans_begin(noise,"+type+transaction"); $fsdbTrans_end(h);
    end
    $finish;
  end
endmodule
