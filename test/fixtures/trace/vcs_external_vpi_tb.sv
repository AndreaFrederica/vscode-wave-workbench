module vcs_external_vpi_tb;
  logic [7:0] q = 0;

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, vcs_external_vpi_tb);
    #1 $external_write;
    #1 $finish;
  end
endmodule
