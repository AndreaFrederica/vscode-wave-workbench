// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module vcs_axi_outstanding_tb;
  bit aclk, aresetn;
  bit awvalid, wvalid, bvalid, arvalid, rvalid;
  bit awready = 1, wready = 1, bready = 1, arready = 1, rready = 1;
  bit wlast = 1, rlast = 1;
  bit [3:0] awid = 1, bid = 1, arid, rid;
  bit [31:0] awaddr = 'h4000, araddr;
  bit [7:0] awlen, arlen;
  bit [1:0] bresp, rresp;

  longint unsigned reads, writes, write_record;
  longint unsigned read_records[int unsigned][$];
  always #1 aclk = !aclk;

  function automatic longint unsigned begin_record(
    input longint unsigned stream, input string label,
    input int unsigned txn_id, input int unsigned address
  );
    longint unsigned record_id = $fsdbTrans_begin(stream, "+type+transaction");
    $fsdbTrans_set_label(record_id, label);
    $fsdbTrans_add_attribute(record_id, txn_id);
    $fsdbTrans_add_attribute(record_id, address);
    return record_id;
  endfunction

  always @(posedge aclk) begin
    if (aresetn) begin
      if (arvalid && arready)
        read_records[int'(arid)].push_back(begin_record(reads, "Read", int'(arid), araddr));
      if (awvalid && awready)
        write_record = begin_record(writes, "Write", int'(awid), awaddr);
      if (bvalid && bready)
        $fsdbTrans_end(write_record);
      if (rvalid && rready && rlast) begin
        longint unsigned record_id;
        if (read_records[int'(rid)].size() == 0)
          $fatal(1, "Unexpected R response ID %0d", rid);
        record_id = read_records[int'(rid)].pop_front();
        $fsdbTrans_end(record_id);
      end
    end
  end

  initial begin
    int prefix_reads, suffix_cycles;
    if (!$value$plusargs("prefix_reads=%d", prefix_reads)) prefix_reads = 0;
    if (!$value$plusargs("suffix_cycles=%d", suffix_cycles)) suffix_cycles = 0;
    $dumpfile("axi.vcd");
    $dumpvars(1, vcs_axi_outstanding_tb);
    $fsdbDumpfile("axi.fsdb");
    $fsdbDumpvars(1, vcs_axi_outstanding_tb);
    reads = $fsdbTrans_create_stream_begin("tb.axi.reads");
    $fsdbTrans_create_stream_end(reads);
    writes = $fsdbTrans_create_stream_begin("tb.axi.writes");
    $fsdbTrans_create_stream_end(writes);
    @(negedge aclk);
    aresetn = 1;
    repeat (prefix_reads) begin
      @(negedge aclk);
      arvalid = 1;
      arid = 3;
      araddr = 'h1000;
      @(negedge aclk);
      arvalid = 0;
      rvalid = 1;
      rid = 3;
      @(negedge aclk);
      rvalid = 0;
    end
    @(negedge aclk);
    arvalid = 1;
    arid = 1;
    araddr = 'h4000;
    awvalid = 1;
    wvalid = 1;
    @(negedge aclk);
    arid = 2;
    araddr = 'h8000;
    awvalid = 0;
    wvalid = 0;
    @(negedge aclk);
    arid = 1;
    araddr = 'h4000;
    @(negedge aclk);
    arvalid = 0;
    bvalid = 1;
    @(negedge aclk);
    bvalid = 0;
    rvalid = 1;
    rid = 2;
    rresp = 2;
    @(negedge aclk);
    rid = 1;
    rresp = 0;
    repeat (2) @(negedge aclk);
    rvalid = 0;
    foreach (read_records[id])
      if (read_records[id].size() != 0)
        $fatal(1, "Outstanding reads for ID %0d", id);
    repeat (suffix_cycles) @(negedge aclk);
    #2 $finish;
  end
endmodule
