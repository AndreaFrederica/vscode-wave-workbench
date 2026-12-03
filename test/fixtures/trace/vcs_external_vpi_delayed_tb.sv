`timescale 1ns/1ns
module vcs_external_vpi_delayed_tb;
  logic [7:0] q = 0;
  import "DPI-C" context task write_q_delayed();

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, vcs_external_vpi_delayed_tb);
    #1 write_q_delayed();
    #2 $finish;
  end
endmodule
