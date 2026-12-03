`timescale 1ns/1ns
module vcs_external_vpi_tb;
  logic [7:0] q = 0;
  import "DPI-C" context task write_q();

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, vcs_external_vpi_tb);
    #1 write_q();
    #1 $finish;
  end
endmodule
